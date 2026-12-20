import {
  DEFAULT_DASHBOARD_LAYOUT,
  type AccountDetail,
  type AccountSummary,
  type DashboardLayout,
  type InternationalAccountDetail,
  type MeSeasonSummary,
  type PerformanceResult,
} from "@gemtrade/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route, SAMPLE_ME } from "../../auth/test-utils";
import { WIDGET_META } from "./widget-meta";

const chartMock = vi.hoisted(() => ({ seriesData: [] as unknown[][] }));

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  LineSeries: "line",
  createChart: () => ({
    addSeries: () => {
      const data: unknown[] = [];
      chartMock.seriesData.push(data);
      return {
        setData: (points: unknown[]) => {
          data.push(...points);
        },
      };
    },
    timeScale: () => ({ fitContent: () => undefined }),
    remove: () => undefined,
  }),
}));

const DASHBOARD_PATH = "/dashboard";
const ME_PATH = "/auth/me";
const UNREAD_PATH = "/notifications/unread-count";
const LAYOUT_PATH = "/dashboard/layout";
const PERFORMANCE_PATH = "/performance?account=base&range=1m&benchmark=VNINDEX";
const ACCOUNTS_PATH = "/accounts";
const BASE_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";

const SAMPLE_ACCOUNTS: readonly AccountSummary[] = [
  {
    id: BASE_ACCOUNT_ID,
    kind: "base",
    purpose: "personal",
    seasonId: null,
    status: "active",
    periodNo: 1,
    initialCash: 1_000_000_000,
    createdAt: "2026-12-01T00:00:00.000Z",
    closedAt: null,
    resetAvailableAt: null,
  },
];

const SAMPLE_BASE_DETAIL: AccountDetail = {
  kind: "base",
  id: BASE_ACCOUNT_ID,
  status: "active",
  periodNo: 1,
  initialCash: 1_000_000_000,
  cash: { available: 900_000_000, held: 0 },
  positions: [
    {
      symbol: "FPT",
      kind: "stock",
      instrumentStatus: "listed",
      available: 1000,
      held: 0,
      pending: 0,
      pendingLots: [],
      avgCost: 100_000,
      lastClose: 105_000,
      lastTradingDate: null,
    },
  ],
};

const NULL_METRICS_PERFORMANCE: PerformanceResult = {
  currency: "VND",
  range: "1m",
  from: null,
  to: null,
  series: [],
  metrics: {
    twr: null,
    maxDrawdown: null,
    volatility: null,
    sharpe: null,
    beta: null,
    alpha: null,
  },
};

const STATIC_WIDGET_ROUTES = [
  route("GET", UNREAD_PATH, () => ({ count: 0 })),
  route("GET", ACCOUNTS_PATH, () => ({ accounts: SAMPLE_ACCOUNTS })),
  route("GET", `/accounts/${BASE_ACCOUNT_ID}`, () => SAMPLE_BASE_DETAIL),
  route("GET", "/watchlists", () => ({ watchlists: [] })),
  route("GET", "/notifications?limit=10", () => ({ items: [], nextCursor: null })),
  route("GET", "/screener/saved", () => ({ screens: [] })),
  route("POST", "/screener/run", () => ({
    asOf: "2026-12-07",
    total: 1,
    offset: 0,
    limit: 200,
    rows: [
      {
        symbol: "FPT",
        exchange: "HOSE",
        kind: "stock",
        companyType: "normal",
        industry: "Technology",
        priceSource: "eod",
        values: {},
      },
    ],
  })),
  route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] })),
  route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX", () => ({ session: "closed", quotes: [] })),
  route("GET", "/quotes?symbols=FPT", () => ({ session: "closed", quotes: [] })),
  route("GET", "/quotes?group=HOSE", () => ({ session: "closed", quotes: [] })),
];

function dashboardRoutes(options: {
  readonly authenticated?: boolean;
  readonly layout?: DashboardLayout;
  readonly performance?: PerformanceResult;
  readonly onSaveLayout?: (body: unknown) => DashboardLayout;
} = {}) {
  const {
    authenticated = true,
    layout = DEFAULT_DASHBOARD_LAYOUT,
    performance = NULL_METRICS_PERFORMANCE,
    onSaveLayout,
  } = options;

  return [
    route("GET", ME_PATH, () => (authenticated ? SAMPLE_ME : problem("UNAUTHENTICATED"))),
    route("GET", LAYOUT_PATH, () => layout),
    route("PUT", LAYOUT_PATH, (requestOptions) =>
      onSaveLayout ? onSaveLayout(requestOptions?.body) : (requestOptions?.body as DashboardLayout),
    ),
    route("GET", PERFORMANCE_PATH, () => performance),
    ...STATIC_WIDGET_ROUTES,
  ];
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DashboardPage — layout and editing", () => {
  it("renders all 8 widgets in the default layout", async () => {
    renderApp(DASHBOARD_PATH, dashboardRoutes());

    const main = await screen.findByRole("main");
    for (const widget of DEFAULT_DASHBOARD_LAYOUT.widgets) {
      const { title } = WIDGET_META[widget.id];
      expect(await within(main).findByRole("region", { name: title })).toBeTruthy();
    }
  });

  it("removes a widget in edit mode and saves the updated layout via PUT /dashboard/layout", async () => {
    let savedPayload: DashboardLayout | undefined;
    const { send } = renderApp(
      DASHBOARD_PATH,
      dashboardRoutes({
        onSaveLayout: (body) => {
          savedPayload = body as DashboardLayout;
          return savedPayload;
        },
      }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Sửa bố cục" }));
    fireEvent.click(await screen.findByRole("button", { name: "Gỡ Bộ lọc theo dõi" }));
    expect(screen.queryByRole("region", { name: "Bộ lọc theo dõi" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("PUT", LAYOUT_PATH, {
        body: expect.objectContaining({ widgets: expect.any(Array) }),
      });
    });

    expect(savedPayload?.widgets.map((w) => w.id)).not.toContain("screen_watch");
    expect(savedPayload?.widgets).toHaveLength(DEFAULT_DASHBOARD_LAYOUT.widgets.length - 1);
  });
});

const WATCHLIST_ID = "33333333-3333-4333-8333-333333333333";
const SAMPLE_DERIVATIVE_QUOTE = {
  v: 1,
  sym: "VN30F1M",
  ts: 1_765_070_000_000,
  px: 13_005,
  ref: 13_000,
  ceil: 13_910,
  floor: 12_090,
  open: 13_000,
  high: 13_010,
  low: 12_990,
  chg: 5,
  chgPct: 0.04,
  vol: 12_000,
  bid: [],
  ask: [],
  session: "CONT",
} as const;

describe("DashboardPage — widget details", () => {
  it("formats watchlist derivative prices using priceScale from useGroupQuotes", async () => {
    renderApp(DASHBOARD_PATH, [
      route("GET", "/watchlists", () => ({
        watchlists: [
          {
            id: WATCHLIST_ID,
            name: "Phái sinh",
            version: 1,
            items: [{ symbol: "VN30F1M", position: 0, tradable: true }],
          },
        ],
      })),
      route("GET", `/quotes?group=watchlist%3A${WATCHLIST_ID}`, () => ({
        session: "CONT",
        priceScales: { VN30F1M: 1 },
        quotes: [SAMPLE_DERIVATIVE_QUOTE],
      })),
      route("GET", "/session", () => ({ phase: "CONT", delayMs: 0 })),
      ...dashboardRoutes(),
    ]);

    const watchlistSection = await screen.findByRole("region", { name: "Danh sách theo dõi" });
    expect(await within(watchlistSection).findByText("1.300,5")).toBeTruthy();
  });

  it("renders widget API errors inside role='alert'", async () => {
    renderApp(DASHBOARD_PATH, [
      route("GET", ACCOUNTS_PATH, () => problem("NOT_FOUND")),
      ...dashboardRoutes(),
    ]);

    const accountSection = await screen.findByRole("region", { name: "Tổng quan tài khoản" });
    expect(await within(accountSection).findByRole("alert")).toBeTruthy();
  });
});

describe("DashboardPage — performance & routing guards", () => {
  it("displays '—' for all 6 BR-90 metrics when performance metrics are null", async () => {
    renderApp(DASHBOARD_PATH, dashboardRoutes({ performance: NULL_METRICS_PERFORMANCE }));

    const perfSection = await screen.findByRole("region", { name: "Hiệu suất đầu tư" });
    await waitFor(() => {
      const metricKeys = ["twr", "maxDrawdown", "volatility", "sharpe", "beta", "alpha"] as const;
      for (const key of metricKeys) {
        const container = perfSection.querySelector(`[data-metric="${key}"]`);
        expect(container).not.toBeNull();
        expect(within(container as HTMLElement).getByText("—")).toBeTruthy();
      }
    });
  });

  it("redirects unauthenticated users visiting /dashboard to /login", async () => {
    const { router } = renderApp(DASHBOARD_PATH, dashboardRoutes({ authenticated: false }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/login");
    });
  });

  it("redirects authenticated users visiting / to /dashboard", async () => {
    const { router } = renderApp("/", dashboardRoutes({ authenticated: true }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe(DASHBOARD_PATH);
    });
  });
});

const COMP_ACCOUNT_ID = "44444444-4444-4444-8444-444444444444";
const COMP_SEASON_ID = "55555555-5555-4555-8555-555555555555";
const COMP_PERFORMANCE_PATH = `/performance?account=base&range=1m&benchmark=VNINDEX&accountId=${COMP_ACCOUNT_ID}`;

function competitionDashboardRoutes() {
  const compAccount: AccountSummary = {
    ...SAMPLE_ACCOUNTS[0]!,
    id: COMP_ACCOUNT_ID,
    purpose: "competition",
    seasonId: COMP_SEASON_ID,
  };
  return [
    route("GET", ACCOUNTS_PATH, () => ({ accounts: [SAMPLE_ACCOUNTS[0]!, compAccount] })),
    route("GET", "/me/seasons", () => ({
      entries: [
        {
          seasonId: COMP_SEASON_ID,
          accountId: COMP_ACCOUNT_ID,
          status: "active",
          disqualifiedReason: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          name: "Giải Mùa Đông",
          market: "vn",
          startsOn: "2026-12-01",
          endsOn: "2026-12-31",
          accountKind: "base",
          seasonStatus: "running",
        },
      ],
    })),
    route("GET", `/accounts/${COMP_ACCOUNT_ID}`, () => ({
      ...SAMPLE_BASE_DETAIL,
      id: COMP_ACCOUNT_ID,
      cash: { available: 500_000_000, held: 0 },
      positions: [],
    })),
    route("GET", COMP_PERFORMANCE_PATH, () => ({
      currency: "VND",
      range: "1m",
      from: null,
      to: null,
      series: [],
      metrics: { twr: null, maxDrawdown: null, volatility: null, sharpe: null, beta: null, alpha: null },
    })),
    ...dashboardRoutes(),
  ];
}

describe("DashboardPage — competition account selector (D2, D3)", () => {
  it("selects a competition account and fetches both account detail and scoped performance", async () => {
    const { send } = renderApp(DASHBOARD_PATH, competitionDashboardRoutes());

    expect(await screen.findByRole("option", { name: "Thi đấu: Giải Mùa Đông" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Tài khoản"), { target: { value: COMP_ACCOUNT_ID } });

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("GET", `/accounts/${COMP_ACCOUNT_ID}`);
      expect(send).toHaveBeenCalledWith("GET", COMP_PERFORMANCE_PATH);
    });
  });
});

const INTL_SERIES_LENGTH = 2;
const INTL_PORTFOLIO_DAY2 = 110;
const INTL_BENCHMARK_DAY2 = 102;
const INTL_PERFORMANCE_PATH = "/performance?account=international&range=1m&benchmark=VNINDEX";

const INTL_PERFORMANCE: PerformanceResult = {
  currency: "USD",
  range: "1m",
  from: "2026-12-01",
  to: "2026-12-02",
  series: [
    { date: "2026-12-01", portfolio: 100, benchmark: 100 },
    { date: "2026-12-02", portfolio: 110, benchmark: 102 },
  ],
  metrics: { twr: 0.1, maxDrawdown: 0, volatility: null, sharpe: null, beta: null, alpha: null },
  international: {
    benchmarkSymbol: "GSPC.US",
    benchmarkNote: "S&P 500 tính bằng USD",
    navUsdCents: 1_100_000,
    dailyPnlUsdCents: 100_000,
    allocationByMarket: [
      { key: "us", valueUsdCents: 200_000 },
      { key: "cash", valueUsdCents: 150_000 },
    ],
    allocationByCurrency: [{ key: "USD", valueUsdCents: 350_000 }],
  },
};

describe("DashboardPage — international performance (BR-198)", () => {
  it("offers the Quốc tế account and draws USD NAV against the S&P 500 with note and allocation", async () => {
    chartMock.seriesData.length = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    const { send } = renderApp(DASHBOARD_PATH, [
      route("GET", INTL_PERFORMANCE_PATH, () => INTL_PERFORMANCE),
      ...dashboardRoutes(),
    ]);

    const perfSection = await screen.findByRole("region", { name: "Hiệu suất đầu tư" });
    const selector = within(perfSection).getByLabelText("Tài khoản hiệu suất");
    expect(within(selector).getByRole("option", { name: "Quốc tế" })).toBeTruthy();
    fireEvent.change(selector, { target: { value: "international" } });

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith("GET", INTL_PERFORMANCE_PATH);
      expect(within(perfSection).getByText("S&P 500 tính bằng USD")).toBeTruthy();
    });
    expect(within(perfSection).queryByLabelText("Chỉ số so sánh")).toBeNull();
    expect(within(perfSection).getByText("S&P 500")).toBeTruthy();
    expect(within(perfSection).getByText(/11\.000,00/)).toBeTruthy();
    expect(within(perfSection).getByText("Cổ phiếu Mỹ")).toBeTruthy();
    expect(within(perfSection).getByText("Tiền mặt")).toBeTruthy();
    await waitFor(() => {
      const drawn = chartMock.seriesData.filter((data) => data.length === INTL_SERIES_LENGTH);
      expect(drawn.some((data) => (data[1] as { value: number }).value === INTL_PORTFOLIO_DAY2)).toBe(true);
      expect(drawn.some((data) => (data[1] as { value: number }).value === INTL_BENCHMARK_DAY2)).toBe(true);
    });
  });
});

const LSE_ACCOUNT_ID = "66666666-6666-4666-8666-666666666666";
const LSE_SEASON_ID = "77777777-7777-4777-8777-777777777777";
const LSE_SEASON_NAME = "Giải London";
const LSE_PERFORMANCE_PATH = `/performance?account=base&range=1m&benchmark=VNINDEX&accountId=${LSE_ACCOUNT_ID}`;

const LSE_DETAIL: InternationalAccountDetail = {
  kind: "international",
  id: LSE_ACCOUNT_ID,
  status: "active",
  periodNo: 1,
  initialCash: 1_000_000,
  wallets: [{ currency: "GBP", available: 600_000, held: 100_000 }],
  navUsdCents: null,
  season: { market: "lse", currency: "GBP", navMinor: 1_050_000 },
  positions: [
    {
      symbol: "VOD.L",
      kind: "stock",
      instrumentStatus: "listed",
      available: 1000,
      held: 0,
      pending: 0,
      pendingLots: [],
      avgCost: 300,
      lastClose: 35_000,
      lastTradingDate: null,
    },
  ],
  marketStatus: "open",
  marketStatuses: { us: "open", xetra: "open", lse: "open", paris: "open", tse: "open" },
};

function lseSeasonRoutes() {
  const account: AccountSummary = {
    ...SAMPLE_ACCOUNTS[0]!,
    id: LSE_ACCOUNT_ID,
    kind: "international",
    purpose: "competition",
    seasonId: LSE_SEASON_ID,
  };
  const entry: MeSeasonSummary = {
    seasonId: LSE_SEASON_ID,
    accountId: LSE_ACCOUNT_ID,
    status: "active",
    disqualifiedReason: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    name: LSE_SEASON_NAME,
    market: "lse",
    startsOn: "2026-12-01",
    endsOn: "2026-12-31",
    accountKind: "international",
    seasonStatus: "running",
  };
  const performance: PerformanceResult = {
    ...INTL_PERFORMANCE,
    currency: "GBP",
    international: undefined,
    season: {
      market: "lse",
      currency: "GBP",
      benchmarkSymbol: "FTSE.L",
      navMinor: 1_050_000,
      dailyPnlMinor: 12_345,
      cashMinor: 700_000,
      positionsMinor: 350_000,
    },
  };
  return [
    route("GET", ACCOUNTS_PATH, () => ({ accounts: [SAMPLE_ACCOUNTS[0]!, account] })),
    route("GET", "/me/seasons", () => ({ entries: [entry] })),
    route("GET", `/accounts/${LSE_ACCOUNT_ID}`, () => LSE_DETAIL),
    route("GET", "/quotes?symbols=VOD.L", () => ({ session: "CONT", quotes: [] })),
    route("GET", LSE_PERFORMANCE_PATH, () => performance),
    ...dashboardRoutes(),
  ];
}

describe("DashboardPage — season account of another market (BR-199)", () => {
  it("values the overview, allocation and performance in the season currency", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    renderApp(DASHBOARD_PATH, lseSeasonRoutes());
    expect(await screen.findByRole("option", { name: `Thi đấu: ${LSE_SEASON_NAME}` })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Tài khoản"), { target: { value: LSE_ACCOUNT_ID } });

    const overview = screen.getByRole("region", { name: "Tổng quan tài khoản" });
    expect(await within(overview).findByText(/10\.500,00\s£/)).toBeTruthy();
    expect(within(overview).getByText(/\+500,00\s£ \(\+5,00%\)/)).toBeTruthy();

    const allocation = screen.getByRole("region", { name: "Phân bổ ngành" });
    expect(await within(allocation).findByText(/66,7% \(7\.000,00\s£\)/)).toBeTruthy();
    expect(within(allocation).getByText(/33,3% \(3\.500,00\s£\)/)).toBeTruthy();

    const performance = screen.getByRole("region", { name: "Hiệu suất đầu tư" });
    expect(await within(performance).findByText("FTSE 100")).toBeTruthy();
    expect(within(performance).getByText(/\+123,45\s£/)).toBeTruthy();
    expect(within(performance).queryByLabelText("Chỉ số so sánh")).toBeNull();
  });
});
