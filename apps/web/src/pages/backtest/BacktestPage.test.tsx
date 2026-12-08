import { BACKTEST_DISCLAIMER, type BacktestRunSummary, type SavedScreen, type Watchlist } from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { renderApp, route, SAMPLE_ME } from "../../auth/test-utils";
import { BACKTEST_STATUS_LABELS } from "./backtest-form";

const ME_PATH = "/auth/me";
const UNREAD_PATH = "/notifications/unread-count";
const BACKTESTS_PATH = "/backtests";
const WATCHLISTS_PATH = "/watchlists";
const SAVED_SCREENS_PATH = "/screener/saved";

const RUN_DONE_ID = "11111111-1111-4111-8111-111111111112";
const RUN_QUEUED_ID = "11111111-1111-4111-8111-111111111113";
const VALID_SCREEN_ID = "22222222-2222-4222-8222-222222222222";
const INVALID_SCREEN_ID = "22222222-2222-4222-8222-222222222223";
const WATCHLIST_ID = "33333333-3333-4333-8333-333333333334";
const HTTP_TOO_MANY_REQUESTS = 429;
const INITIAL_CASH = 1_000_000_000;
const PRICE_44500 = 44_500;
const MAX_POSITIONS = 10;
const POSITION_PCT = 0.1;
const SAMPLE_TWR = 0.1845;

function makeRun(overrides: Partial<BacktestRunSummary> = {}): BacktestRunSummary {
  return {
    id: RUN_DONE_ID,
    status: "done",
    spec: {
      universe: { kind: "symbol", symbol: "FPT" },
      from: "2024-01-01",
      to: "2025-01-01",
      timeframe: "1D",
      entry: [{ left: { kind: "price" }, op: ">=", right: { kind: "const", value: PRICE_44500 } }],
      exit: [],
      positionPctNav: POSITION_PCT,
      maxPositions: MAX_POSITIONS,
      initialCash: INITIAL_CASH,
      benchmark: "VNINDEX",
    },
    resolvedSymbolsCount: 1,
    warnings: [],
    createdAt: "2026-12-06T08:30:00.000Z",
    startedAt: "2026-12-06T08:30:02.000Z",
    finishedAt: "2026-12-06T08:30:10.000Z",
    error: null,
    metrics: {
      twr: SAMPLE_TWR,
      maxDrawdown: 0.05,
      volatility: 0.12,
      sharpe: 1.4,
      beta: 0.9,
      alpha: 0.04,
      winRate: 0.6,
      avgTradePnl: 1_500_000,
      tradeCount: 5,
    },
    ...overrides,
  };
}

const SAMPLE_ISO = "2026-12-01T00:00:00.000Z";
const SAMPLE_WATCHLISTS: readonly Watchlist[] = [
  {
    id: WATCHLIST_ID,
    name: "Danh sách VN30",
    version: 1,
    items: [
      { symbol: "FPT", position: 0, tradable: true },
      { symbol: "VCB", position: 1, tradable: true },
    ],
  },
];

const SAMPLE_SCREENS: readonly SavedScreen[] = [
  {
    id: VALID_SCREEN_ID,
    name: "Cổ phiếu tăng trưởng",
    query: {
      conditions: [{ field: "pe", op: "lte", value: 15 }],
      sort: { field: "market_cap", direction: "desc" },
      columns: [],
      limit: 50,
      offset: 0,
    },
    invalidReason: null,
    notifyOnChange: false,
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  },
  {
    id: INVALID_SCREEN_ID,
    name: "Bộ lọc cũ bị lỗi",
    query: null,
    invalidReason: "field removed",
    notifyOnChange: false,
    createdAt: SAMPLE_ISO,
    updatedAt: SAMPLE_ISO,
  },
];

const baseRoutes = (runs: readonly BacktestRunSummary[] = []) => [
  route("GET", ME_PATH, () => SAMPLE_ME),
  route("GET", UNREAD_PATH, () => ({ count: 0 })),
  route("GET", BACKTESTS_PATH, () => ({ items: runs })),
  route("GET", WATCHLISTS_PATH, () => ({ watchlists: SAMPLE_WATCHLISTS })),
  route("GET", SAVED_SCREENS_PATH, () => ({ screens: SAMPLE_SCREENS })),
];

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BacktestPage — form validation and limits", () => {
  it("disables the add-entry-clause button when 3 entry clauses exist", async () => {
    renderApp("/backtest", baseRoutes());

    const addEntryButton = (await screen.findByRole("button", {
      name: "Thêm điều kiện mua",
    })) as HTMLButtonElement;
    expect(addEntryButton.disabled).toBe(false);

    fireEvent.click(addEntryButton);
    expect(addEntryButton.disabled).toBe(false);

    fireEvent.click(addEntryButton);
    expect(addEntryButton.disabled).toBe(true);
  });

  it("reports a validation error for an 11-year date range without calling POST /backtests", async () => {
    const { send } = renderApp("/backtest", baseRoutes());

    const symbolInput = await screen.findByLabelText("Mã chứng khoán");
    fireEvent.change(symbolInput, { target: { value: "FPT" } });
    fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2015-01-01" } });
    fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("Giá trị vế phải mua 1"), { target: { value: "44.500" } });

    fireEvent.click(screen.getByRole("button", { name: "Chạy backtest" }));

    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("10 năm");
    expect(send).not.toHaveBeenCalledWith("POST", BACKTESTS_PATH, expect.anything());
  });

  it("shows exact daily-limit Vietnamese message in role=alert on 429 BACKTEST_DAILY_LIMIT", async () => {
    renderApp("/backtest", [
      ...baseRoutes(),
      route(
        "POST",
        BACKTESTS_PATH,
        () => new ApiError({ status: HTTP_TOO_MANY_REQUESTS, code: "BACKTEST_DAILY_LIMIT" }),
      ),
    ]);

    const symbolInput = await screen.findByLabelText("Mã chứng khoán");
    fireEvent.change(symbolInput, { target: { value: "FPT" } });
    fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2024-01-01" } });
    fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2025-01-01" } });
    fireEvent.change(screen.getByLabelText("Giá trị vế phải mua 1"), { target: { value: "44.500" } });

    fireEvent.click(screen.getByRole("button", { name: "Chạy backtest" }));

    const alertBox = await screen.findByRole("alert");
    expect(alertBox.textContent).toContain("Bạn đã dùng hết 10 lần backtest hôm nay");
  });
});

describe("BacktestPage — universe selector and run list", () => {
  it("lists valid saved screens from GET /screener/saved and excludes screens with invalidReason !== null", async () => {
    renderApp("/backtest", baseRoutes());

    const universeSelect = await screen.findByLabelText("Phạm vi mã");
    fireEvent.change(universeSelect, { target: { value: "screen" } });

    const screenSelect = await screen.findByLabelText("Bộ lọc đã lưu");
    await waitFor(() => {
      expect(screenSelect.textContent).toContain("Cổ phiếu tăng trưởng");
    });
    expect(screenSelect.textContent).not.toContain("Bộ lọc cũ bị lỗi");
  });

  it("renders status and TWR summary for each run in the run list", async () => {
    const doneRun = makeRun();
    const queuedRun = makeRun({
      id: RUN_QUEUED_ID,
      status: "queued",
      metrics: null,
    });
    renderApp("/backtest", baseRoutes([doneRun, queuedRun]));

    expect(await screen.findByText("Hoàn thành")).toBeTruthy();
    expect(screen.getByText("+18,45%")).toBeTruthy();
    expect(screen.getByText("Đang chờ chạy")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
  });
});

describe("BacktestPage — submission and auth gating", () => {
  it("navigates to /backtest/$id after POST /backtests returns 202", async () => {
    const { router } = renderApp("/backtest", [
      ...baseRoutes(),
      route("POST", BACKTESTS_PATH, () => ({
        id: RUN_DONE_ID,
        status: "queued",
        resolvedSymbolsCount: 1,
        warnings: [],
        createdAt: "2026-12-06T08:30:00.000Z",
      })),
    ]);

    const symbolInput = await screen.findByLabelText("Mã chứng khoán");
    fireEvent.change(symbolInput, { target: { value: "FPT" } });
    fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2024-01-01" } });
    fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2025-01-01" } });
    fireEvent.change(screen.getByLabelText("Giá trị vế phải mua 1"), { target: { value: "44.500" } });

    fireEvent.click(screen.getByRole("button", { name: "Chạy backtest" }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/backtest/${RUN_DONE_ID}`);
    });
  });

  it("shows email verification notice for unverified users", async () => {
    renderApp("/backtest", [
      route("GET", ME_PATH, () => ({ ...SAMPLE_ME, emailVerified: false })),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
    ]);

    const notice = await screen.findByText(/Hãy xác thực email trước khi sử dụng tính năng backtest/i);
    expect(notice.getAttribute("role")).toBe("status");
  });
});

describe("BacktestPage — async dropdown selection", () => {
  it("submits the first loaded screen id when user switches to screen before GET /screener/saved resolves", async () => {
    let resolveScreens!: (value: { readonly screens: readonly SavedScreen[] }) => void;
    const screensPromise = new Promise<{ readonly screens: readonly SavedScreen[] }>((resolve) => {
      resolveScreens = resolve;
    });

    const { send } = renderApp("/backtest", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", BACKTESTS_PATH, () => ({ items: [] })),
      route("GET", WATCHLISTS_PATH, () => ({ watchlists: SAMPLE_WATCHLISTS })),
      route("GET", SAVED_SCREENS_PATH, () => screensPromise),
      route("POST", BACKTESTS_PATH, () => ({
        id: RUN_DONE_ID,
        status: "queued",
        resolvedSymbolsCount: 1,
        warnings: [],
        createdAt: "2026-12-06T08:30:00.000Z",
      })),
    ]);

    const universeSelect = await screen.findByLabelText("Phạm vi mã");
    fireEvent.change(universeSelect, { target: { value: "screen" } });

    resolveScreens({ screens: [SAMPLE_SCREENS[0]!] });

    const screenSelect = await screen.findByLabelText("Bộ lọc đã lưu");
    await waitFor(() => {
      expect(screenSelect.textContent).toContain("Cổ phiếu tăng trưởng");
    });

    fireEvent.change(screen.getByLabelText("Từ ngày"), { target: { value: "2024-01-01" } });
    fireEvent.change(screen.getByLabelText("Đến ngày"), { target: { value: "2025-01-01" } });
    fireEvent.change(screen.getByLabelText("Giá trị vế phải mua 1"), { target: { value: "44.500" } });
    fireEvent.click(screen.getByRole("button", { name: "Chạy backtest" }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        "POST",
        BACKTESTS_PATH,
        expect.objectContaining({
          body: expect.objectContaining({
            universe: { kind: "screen", screenId: VALID_SCREEN_ID },
          }),
        }),
      );
    });
  });
});

describe("BacktestPage — unverified disclaimer (B3)", () => {
  it("still renders BACKTEST_DISCLAIMER for unverified users (BR-106)", async () => {
    renderApp("/backtest", [
      route("GET", ME_PATH, () => ({ ...SAMPLE_ME, emailVerified: false })),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
    ]);

    expect(await screen.findByText(/Hãy xác thực email trước khi sử dụng tính năng backtest/i)).toBeTruthy();
    expect(screen.getByText(BACKTEST_DISCLAIMER)).toBeTruthy();
  });
});

describe("BacktestPage — run list polling (B5)", () => {
  it("polls GET /backtests while any run is queued/running until it finishes", async () => {
    let fetchCount = 0;
    const pollWaitMs = 3500;
    renderApp("/backtest", [
      route("GET", ME_PATH, () => SAMPLE_ME),
      route("GET", UNREAD_PATH, () => ({ count: 0 })),
      route("GET", WATCHLISTS_PATH, () => ({ watchlists: SAMPLE_WATCHLISTS })),
      route("GET", SAVED_SCREENS_PATH, () => ({ screens: SAMPLE_SCREENS })),
      route("GET", BACKTESTS_PATH, () => {
        fetchCount += 1;
        return {
          items: [
            fetchCount === 1
              ? makeRun({ id: RUN_QUEUED_ID, status: "queued", startedAt: null, finishedAt: null, metrics: null })
              : makeRun({ id: RUN_QUEUED_ID, status: "done" }),
          ],
        };
      }),
    ]);

    expect(await screen.findByText(BACKTEST_STATUS_LABELS.queued)).toBeTruthy();
    await waitFor(
      () => {
        expect(screen.getByText(BACKTEST_STATUS_LABELS.done)).toBeTruthy();
      },
      { timeout: pollWaitMs },
    );
    const minimumPolls = 2;
    expect(fetchCount).toBeGreaterThanOrEqual(minimumPolls);
  });
});
