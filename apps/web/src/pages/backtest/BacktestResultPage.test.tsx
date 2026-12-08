import { BACKTEST_DISCLAIMER, type BacktestRunDetail } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, route, SAMPLE_ME, type FakeRoute } from "../../auth/test-utils";
import { createMarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import type { WsClient } from "../../realtime/ws-client";
import { createAppRouter } from "../../router";
import { normalizeEquitySeries } from "./backtest-result";

const ME_PATH = "/auth/me";
const UNREAD_PATH = "/notifications/unread-count";
const RUN_ID = "11111111-1111-4111-8111-111111111199";
const RUN_PATH = `/backtests/${RUN_ID}`;
const NOTIF_ID = "22222222-2222-4222-8222-222222222299";
const POLL_INTERVAL_MS = 2000;
const FLUSH_TIMER_MS = 100;
const EXTRA_POLL_CYCLES = 3;
const INITIAL_CASH = 1_000_000_000;
const ENTRY_PRICE = 95_000;
const EXIT_PRICE = 104_500;
const TRADE_QTY = 1000;
const TRADE_PNL = 9_200_000;
const TRADE_PNL_PCT = 0.0968;
const TRADE_FEE = 200_000;
const TRADE_TAX = 100_000;

const SAMPLE_SPEC: BacktestRunDetail["spec"] = {
  universe: { kind: "symbol", symbol: "FPT" },
  from: "2024-01-01",
  to: "2025-01-01",
  timeframe: "1D",
  entry: [{ left: { kind: "price" }, op: ">=", right: { kind: "const", value: 90_000 } }],
  exit: [],
  positionPctNav: 0.1,
  maxPositions: 10,
  initialCash: INITIAL_CASH,
  benchmark: "VNINDEX",
};

const SAMPLE_RESULT: NonNullable<BacktestRunDetail["result"]> = {
  equity: [
    { date: "2024-01-02", equity: INITIAL_CASH, benchmark: 1130 },
    { date: "2024-06-03", equity: 1_092_000_000, benchmark: 1280 },
  ],
  trades: [
    {
      symbol: "FPT",
      entryDate: "2024-01-03",
      exitDate: "2024-06-03",
      entryPrice: ENTRY_PRICE,
      exitPrice: EXIT_PRICE,
      quantity: TRADE_QTY,
      pnl: TRADE_PNL,
      pnlPct: TRADE_PNL_PCT,
      fee: TRADE_FEE,
      tax: TRADE_TAX,
      exitReason: "take_profit",
    },
  ],
  metrics: {
    twr: 0.092,
    maxDrawdown: 0.045,
    volatility: 0.125,
    sharpe: 1.42,
    beta: null,
    alpha: null,
    winRate: 1,
    avgTradePnl: TRADE_PNL,
    tradeCount: 1,
  },
  disclaimer: BACKTEST_DISCLAIMER,
};

function makeRunDetail(overrides: Partial<BacktestRunDetail> = {}): BacktestRunDetail {
  return {
    id: RUN_ID,
    status: "done",
    spec: SAMPLE_SPEC,
    resolvedSymbols: ["FPT"],
    warnings: [],
    createdAt: "2026-12-06T08:30:00.000Z",
    startedAt: "2026-12-06T08:30:02.000Z",
    finishedAt: "2026-12-06T08:30:10.000Z",
    error: null,
    result: SAMPLE_RESULT,
    disclaimer: BACKTEST_DISCLAIMER,
    ...overrides,
  };
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function createFakeWsClient() {
  const eventListeners = new Map<string, Set<(id: string) => void>>();
  const reconnectListeners = new Set<() => void>();
  const subscribedChannels: string[] = [];

  const wsClient: WsClient = {
    status: "open",
    subscribe: (channels) => {
      subscribedChannels.push(...channels);
      return () => {};
    },
    onEvent: (kind, callback) => {
      let set = eventListeners.get(kind);
      if (!set) {
        set = new Set();
        eventListeners.set(kind, set);
      }
      set.add(callback);
      return () => {
        set.delete(callback);
      };
    },
    onReconnect: (callback) => {
      reconnectListeners.add(callback);
      return () => {
        reconnectListeners.delete(callback);
      };
    },
    onStatusChange: () => () => {},
    reconnect: () => {},
    close: () => {},
  };

  const emitEvent = (kind: string, id: string) => {
    for (const listener of eventListeners.get(kind) ?? []) listener(id);
  };

  return { wsClient, emitEvent, subscribedChannels };
}

function renderResultPage(routes: readonly FakeRoute[]) {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  const fake = createFakeClient(routes);
  const ws = createFakeWsClient();
  const store = createMarketStore();
  const router = createAppRouter({ history: createMemoryHistory({ initialEntries: [`/backtest/${RUN_ID}`] }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={ws.wsClient} store={store}>
          <RouterProvider router={router} />
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );

  return { ...fake, ...ws, router, queryClient };
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BacktestResultPage — polling and realtime refresh", () => {
  it("renders 'Đang chờ chạy' in queued state and polls GET /backtests/:id every 2000ms", async () => {
    vi.useFakeTimers();
    let fetchCount = 0;
    const queuedRun = makeRunDetail({ status: "queued", startedAt: null, finishedAt: null, result: null });

    renderResultPage([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", RUN_PATH, () => {
        fetchCount += 1;
        return queuedRun;
      }),
    ]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FLUSH_TIMER_MS);
    });
    expect(screen.getByText("Đang chờ chạy")).toBeTruthy();
    const countBeforePoll = fetchCount;
    expect(countBeforePoll).toBeGreaterThanOrEqual(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    });
    expect(fetchCount).toBeGreaterThan(countBeforePoll);
  });

  it("immediately refetches GET /backtests/:id when a backtest_done notification arrives via realtime", async () => {
    let currentRun = makeRunDetail({ status: "running", finishedAt: null, result: null });
    let fetchCount = 0;

    const { emitEvent, subscribedChannels } = renderResultPage([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", RUN_PATH, () => {
        fetchCount += 1;
        return currentRun;
      }),
    ]);

    expect(await screen.findByText("Đang chạy")).toBeTruthy();
    await waitFor(() => expect(subscribedChannels).toContain(`user:${SAMPLE_ME.id}`));
    const countBeforeEvent = fetchCount;

    currentRun = makeRunDetail({ status: "done" });
    act(() => {
      emitEvent("notification", NOTIF_ID);
    });

    await waitFor(() => {
      expect(fetchCount).toBeGreaterThan(countBeforeEvent);
    });
    expect(await screen.findByTestId("backtest-equity-chart")).toBeTruthy();
  });
});

describe("BacktestResultPage — done, failed, warnings, and disclaimer", () => {
  it("renders equity chart container, all 9 metrics (including '—' for null), and trades table rows when done", async () => {
    const doneRun = makeRunDetail();
    renderResultPage([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", RUN_PATH, () => doneRun),
    ]);

    expect(await screen.findByTestId("backtest-equity-chart")).toBeTruthy();

    const metricKeys = [
      "twr",
      "maxDrawdown",
      "volatility",
      "sharpe",
      "beta",
      "alpha",
      "winRate",
      "avgTradePnl",
      "tradeCount",
    ] as const;

    for (const key of metricKeys) {
      const cell = document.querySelector(`[data-metric="${key}"]`);
      expect(cell).not.toBeNull();
    }

    expect(document.querySelector('[data-metric="twr"]')?.textContent).toContain("+9,20%");
    expect(document.querySelector('[data-metric="maxDrawdown"]')?.textContent).toBe("Max Drawdown4,50%");
    expect(document.querySelector('[data-metric="beta"]')?.textContent).toContain("—");
    expect(document.querySelector('[data-metric="alpha"]')?.textContent).toContain("—");
    expect(document.querySelector('[data-metric="tradeCount"]')?.textContent).toContain("1");

    const table = screen.getByRole("table");
    expect(table.textContent).toContain("FPT");
    expect(table.textContent).toContain("2024-01-03");
    expect(table.textContent).toContain("2024-06-03");
    expect(table.textContent).toContain("Chốt lời");
  });

  it("renders run.error inside role='alert' when status is failed", async () => {
    const failedRun = makeRunDetail({
      status: "failed",
      result: null,
      error: "Không đủ dữ liệu lịch sử để chạy backtest.",
    });
    renderResultPage([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", RUN_PATH, () => failedRun),
    ]);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Không đủ dữ liệu lịch sử để chạy backtest.");
  });
});

describe("BacktestResultPage — disclaimer and warnings", () => {
  it("always renders BACKTEST_DISCLAIMER across queued, running, done, and failed states", async () => {
    const statuses = ["queued", "running", "done", "failed"] as const;
    for (const status of statuses) {
      const run = makeRunDetail({
        status,
        result: status === "done" ? makeRunDetail().result : null,
        error: status === "failed" ? "timeout" : null,
      });
      renderResultPage([
        route("GET", ME_PATH, () => SAMPLE_ME),
        route("GET", UNREAD_PATH, () => ({ count: 0 })),
        route("GET", RUN_PATH, () => run),
      ]);

      expect(await screen.findByText(BACKTEST_DISCLAIMER)).toBeTruthy();
      cleanup();
    }
  });

  it("renders Vietnamese explanations for survivorship_bias, universe_truncated, and unknown warnings cleanly", async () => {
    const runWithWarnings = makeRunDetail({
      warnings: ["survivorship_bias", "universe_truncated", "custom_warning_code"],
    });
    renderResultPage([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", RUN_PATH, () => runWithWarnings),
    ]);

    expect(await screen.findByText(/thiên lệch sống sót/i)).toBeTruthy();
    expect(screen.getByText(/100 mã/i)).toBeTruthy();
    expect(screen.getByText("custom_warning_code")).toBeTruthy();
  });
});

describe("BacktestResultPage — stop polling, unverified guard, and normalization", () => {
  it("stops polling once status is done and shows email prompt for unverified users", async () => {
    vi.useFakeTimers();
    let fetchCount = 0;
    renderResultPage([
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", RUN_PATH, () => {
        fetchCount += 1;
        return makeRunDetail({ status: "done" });
      }),
    ]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FLUSH_TIMER_MS);
    });
    const initialCount = fetchCount;
    expect(initialCount).toBeGreaterThanOrEqual(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * EXTRA_POLL_CYCLES);
    });
    expect(fetchCount).toBe(initialCount);

    cleanup();
    vi.useRealTimers();

    renderResultPage([
      route("GET", ME_PATH, () => ({ ...SAMPLE_ME, emailVerified: false })),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
    ]);

    expect(await screen.findByText(/Hãy xác thực email trước khi sử dụng tính năng backtest/i)).toBeTruthy();
    expect(screen.getByText(BACKTEST_DISCLAIMER)).toBeTruthy();
  });

  it("normalizes equity and benchmark series to base 100", () => {
    const expectedBase = 100;
    const expectedEquityMid = 110;
    const expectedEquityEnd = 120;
    const expectedBenchmarkEnd = 105;
    const normalized = normalizeEquitySeries([
      { date: "2024-01-02", equity: 1_000_000_000, benchmark: 1000 },
      { date: "2024-01-03", equity: 1_100_000_000, benchmark: null },
      { date: "2024-01-04", equity: 1_200_000_000, benchmark: 1050 },
    ]);

    expect(normalized.equity.map((point) => point.date)).toEqual(["2024-01-02", "2024-01-03", "2024-01-04"]);
    expect(normalized.equity[0]?.value).toBeCloseTo(expectedBase);
    expect(normalized.equity[1]?.value).toBeCloseTo(expectedEquityMid);
    expect(normalized.equity[2]?.value).toBeCloseTo(expectedEquityEnd);
    expect(normalized.benchmark.map((point) => point.date)).toEqual(["2024-01-02", "2024-01-04"]);
    expect(normalized.benchmark[0]?.value).toBeCloseTo(expectedBase);
    expect(normalized.benchmark[1]?.value).toBeCloseTo(expectedBenchmarkEnd);
  });
});

describe("normalizeEquitySeries — common base date (B4)", () => {
  it("normalizes equity and benchmark to 100 on their first common date when day 1 benchmark is null", () => {
    const expectedBase = 100;
    const expectedEnd = 110;
    const normalized = normalizeEquitySeries([
      { date: "2024-02-01", equity: 1_000_000_000, benchmark: null },
      { date: "2024-02-02", equity: 1_200_000_000, benchmark: 1000 },
      { date: "2024-02-03", equity: 1_320_000_000, benchmark: 1100 },
    ]);

    expect(normalized.equity[1]?.value).toBeCloseTo(expectedBase);
    expect(normalized.equity[2]?.value).toBeCloseTo(expectedEnd);
    expect(normalized.benchmark[0]?.value).toBeCloseTo(expectedBase);
    expect(normalized.benchmark[1]?.value).toBeCloseTo(expectedEnd);
  });
});
