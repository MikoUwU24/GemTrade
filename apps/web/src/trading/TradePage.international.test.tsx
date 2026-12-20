import type {
  AccountDetail,
  AccountSummary,
  FxOrder,
  FxRatesResponse,
  InternationalAccountDetail,
  MeSeasonSummary,
  Order,
  QuoteWithFreshness,
  TradingInfo,
} from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, route, SAMPLE_ME } from "../auth/test-utils";
import { ToastProvider } from "../components/Toaster";
import { formatMoney } from "../format/money";
import { createMarketStore } from "../realtime/market-store";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import type { WsClient } from "../realtime/ws-client";
import { TradePage } from "./TradePage";
import { ACCOUNT_ID } from "./trading-test-utils";

const INTL_ID = "99999999-9999-4999-8999-999999999999";
const INITIAL_USD_CENTS = 10_000_000;
const AAPL_PRICE_CENTS = 33_865;
const CREATED_AT = "2030-05-01T00:00:00.000Z";
const INTL_TAB_LABEL = "Quốc tế";
const FX_ORDERS_ROUTE = "/trading/fx-orders";

const BASE_SUMMARY: AccountSummary = {
  id: ACCOUNT_ID,
  kind: "base",
  purpose: "personal",
  seasonId: null,
  status: "active",
  periodNo: 1,
  initialCash: 1_000_000_000,
  createdAt: CREATED_AT,
  closedAt: null,
  resetAvailableAt: null,
};

const INTL_SUMMARY: AccountSummary = {
  id: INTL_ID,
  kind: "international",
  purpose: "personal",
  seasonId: null,
  status: "active",
  periodNo: 1,
  initialCash: INITIAL_USD_CENTS,
  createdAt: CREATED_AT,
  closedAt: null,
  resetAvailableAt: null,
};

const BASE_DETAIL: AccountDetail = {
  kind: "base",
  id: ACCOUNT_ID,
  status: "active",
  periodNo: 1,
  initialCash: 1_000_000_000,
  cash: { available: 1_000_000_000, held: 0 },
  positions: [],
};

const INTL_DETAIL: InternationalAccountDetail = {
  kind: "international",
  id: INTL_ID,
  status: "active",
  periodNo: 1,
  initialCash: INITIAL_USD_CENTS,
  wallets: [
    { currency: "USD", available: INITIAL_USD_CENTS, held: 0 },
    { currency: "EUR", available: 0, held: 0 },
    { currency: "GBP", available: 0, held: 0 },
    { currency: "JPY", available: 0, held: 0 },
  ],
  navUsdCents: INITIAL_USD_CENTS,
  positions: [],
  marketStatus: "open",
  marketStatuses: { us: "open", xetra: "open", lse: "open", paris: "open", tse: "open" },
};

const FPT_INFO: TradingInfo = {
  symbol: "FPT",
  contractSymbol: "FPT",
  kind: "stock",
  exchange: "HOSE",
  status: "listed",
  priceScale: 0,
  tradingDate: "2030-05-06",
  phase: "CONT",
  tradable: true,
  lastTradingDate: null,
  lotSize: 100,
  tickSizes: [{ minPrice: 0, tick: 50 }],
  limits: { ref: 44_900, ceil: 48_000, floor: 41_800 },
  fees: { tradeFeeBps: 15, sellTaxBps: 10 },
  futures: null,
};

const AAPL_INFO: TradingInfo = {
  symbol: "AAPL.US",
  contractSymbol: "AAPL.US",
  kind: "stock",
  exchange: "NASDAQ",
  status: "listed",
  priceScale: 2,
  tradingDate: "2030-05-06",
  phase: "CONT",
  tradable: true,
  lastTradingDate: null,
  lotSize: 1,
  tickSizes: [{ minPrice: 100, tick: 1 }],
  limits: null,
  fees: { tradeFeeBps: 0, sellTaxBps: 0 },
  futures: null,
  us: { minTradablePrice: 100, mktHoldBps: 500, secFeeSellPerMillion: 0, refPrice: 33_865 },
};

const FX_RATES: FxRatesResponse = {
  rates: { EURUSD: "1.10000000", GBPUSD: "1.25000000", USDJPY: "150.00000000" },
  asOf: "2030-05-06T14:10:00.000Z",
};

const FAKE_WS = {
  subscribe: () => () => undefined,
  onEvent: () => () => undefined,
  onReconnect: () => () => undefined,
  onTick: () => () => undefined,
  onState: () => () => undefined,
  reconnect: () => undefined,
  destroy: () => undefined,
} as unknown as WsClient;

function makeUsQuote(freshness: QuoteWithFreshness["freshness"]): QuoteWithFreshness {
  return {
    v: 1,
    sym: "AAPL.US",
    ts: 1_763_620_200_000,
    px: 33_865,
    ref: 33_865,
    ceil: 0,
    floor: 0,
    open: 33_865,
    high: 33_865,
    low: 33_865,
    chg: 0,
    chgPct: 0,
    vol: 1000,
    bid: [],
    ask: [],
    session: "CONT",
    freshness,
  };
}

function renderTradePageIntl(
  extraRoutes: ReturnType<typeof route>[] = [],
  initialSymbol = "FPT",
  initialSide?: "buy" | "sell",
) {
  const store = createMarketStore();
  const fake = createFakeClient([
    ...extraRoutes,
    route("GET", "/auth/me", () => SAMPLE_ME),
    route("GET", `/accounts/${ACCOUNT_ID}`, () => BASE_DETAIL),
    route("GET", `/accounts/${ACCOUNT_ID}/orders`, () => ({ orders: [] as Order[] })),
    route("GET", "/instruments/FPT/trading-info", () => FPT_INFO),
    route("GET", "/instruments/AAPL.US/trading-info", () => AAPL_INFO),
    route("GET", `/accounts/${INTL_ID}/orders`, () => ({ orders: [] as Order[] })),
    route("GET", "/trading/fx-rates", () => FX_RATES),
    route("GET", `/quotes?symbols=${encodeURIComponent("AAPL.US")}`, () => ({
      quotes: [makeUsQuote({ class: "delayed", asOf: "2030-05-06T14:30:00.000Z" })],
      session: "CONT",
    })),
  ]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={FAKE_WS} store={store}>
          <ToastProvider>
            <TradePage initialSymbol={initialSymbol} initialSide={initialSide} />
          </ToastProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return fake;
}

const moneyText = (amountMinor: number, currency: "USD" | "EUR" | "GBP" | "JPY") =>
  formatMoney(amountMinor, currency).replaceAll("\u00a0", " ");

afterEach(cleanup);

describe("TradePage international flow (RF16) — onboarding & health", () => {
  it("shows OpenInternationalCard when missing, opens account, and shows 4 wallets + US order ticket", async () => {
    let hasInternational = false;
    renderTradePageIntl([
      route("GET", "/accounts", () => ({
        accounts: hasInternational ? [BASE_SUMMARY, INTL_SUMMARY] : [BASE_SUMMARY],
      })),
      route("GET", `/accounts/${INTL_ID}`, () => INTL_DETAIL),
      route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
      route("POST", "/trading/accounts/international", () => {
        hasInternational = true;
        return {
          account: {
            id: INTL_ID,
            kind: "international",
            wallets: INTL_DETAIL.wallets,
            navUsdCents: INITIAL_USD_CENTS,
          },
        };
      }),
    ]);

    await waitFor(() => expect(screen.getByRole("button", { name: INTL_TAB_LABEL })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: INTL_TAB_LABEL }));

    expect(await screen.findByRole("button", { name: "Mở tài khoản quốc tế" })).toBeTruthy();
    expect(screen.getByText(/15 phút/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Mở tài khoản quốc tế" }));

    await waitFor(() => expect(screen.getAllByText(moneyText(INITIAL_USD_CENTS, "USD")).length).toBeGreaterThanOrEqual(1));
    expect(screen.getAllByText(moneyText(0, "EUR")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(moneyText(0, "GBP")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(moneyText(0, "JPY")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Dữ liệu: Alpaca \(IEX\/SIP\), Yahoo Finance/)).toBeTruthy();
  });
});

describe("TradePage international flow (RF16) — degraded & lost quote", () => {
  it("shows DegradedBanner, disables submit, and hides lost price in TicketQuote", async () => {
    renderTradePageIntl([
      route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
      route("GET", `/accounts/${INTL_ID}`, () => ({ ...INTL_DETAIL, marketStatus: "degraded" })),
      route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
      route("GET", `/quotes?symbols=${encodeURIComponent("AAPL.US")}`, () => ({
        quotes: [makeUsQuote({ class: "lost", asOf: "2030-05-06T14:30:00.000Z" })],
        session: "CONT",
      })),
    ]);

    await waitFor(() => expect(screen.getByRole("button", { name: INTL_TAB_LABEL })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: INTL_TAB_LABEL }));

    expect(await screen.findByRole("alert")).toBeTruthy();
    const submitButton = await screen.findByRole("button", { name: "Đặt lệnh" });
    expect((submitButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Mất dữ liệu")).toBeTruthy();
    expect(screen.queryByText(moneyText(AAPL_PRICE_CENTS, "USD"))).toBeNull();
  });
});

const NY_ORDER: Order = {
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  accountId: INTL_ID,
  clientOrderId: "us-1",
  symbol: "AAPL.US",
  requestedSymbol: "AAPL.US",
  side: "buy",
  type: "LO",
  quantity: 3,
  limitPrice: AAPL_PRICE_CENTS,
  filledQuantity: 0,
  status: "open",
  placedAt: "2027-03-14T07:01:00.000Z", // 03:01:00 EDT in America/New_York
  eligibleFrom: "2027-03-14T07:01:00.000Z",
  tradingDate: "2027-03-14",
};

describe("TradePage international flow (RF16) — orders & reset", () => {
  it("submits US LO order (338,65 x 3 -> 33865), formats OrderBook in NY time & USD, and formats ResetAccountDialog in USD", async () => {
    let placedOrderBody: unknown;
    renderTradePageIntl([
      route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
      route("GET", `/accounts/${INTL_ID}`, () => INTL_DETAIL),
      route("GET", `/accounts/${INTL_ID}/orders`, () => ({ orders: [NY_ORDER] })),
      route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
      route("POST", `/accounts/${INTL_ID}/orders`, (options) => {
        placedOrderBody = options?.body;
        return NY_ORDER;
      }),
    ]);

    await waitFor(() => expect(screen.getByRole("button", { name: INTL_TAB_LABEL })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: INTL_TAB_LABEL }));

    await waitFor(() => expect(screen.getByText("03:01:00")).toBeTruthy());
    expect(screen.getAllByText(moneyText(AAPL_PRICE_CENTS, "USD")).length).toBeGreaterThanOrEqual(1);

    fireEvent.change(screen.getByLabelText("Khối lượng"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Giá (USD)"), { target: { value: "338,65" } });
    fireEvent.click(screen.getByRole("button", { name: "Đặt lệnh" }));

    await waitFor(() =>
      expect(placedOrderBody).toMatchObject({
        symbol: "AAPL.US",
        side: "buy",
        type: "LO",
        quantity: 3,
        limitPrice: AAPL_PRICE_CENTS,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Đặt lại tài khoản" }));
    expect(
      await screen.findByText(new RegExp(`Tài khoản sẽ về ${moneyText(INITIAL_USD_CENTS, "USD").replaceAll("$", "\\$")}`)),
    ).toBeTruthy();
  });
});

describe("TradePage international flow (RF16) — FX exchange", () => {
  it("opens FxDialog from Đổi tiền, places USD->EUR order, and cancels pending order in FxOrdersList", async () => {
    const fxId = "55555555-5555-4555-8555-555555555555";
    let fxOrders: FxOrder[] = [];
    let cancelledId: string | undefined;

    renderTradePageIntl([
      route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
      route("GET", `/accounts/${INTL_ID}`, () => INTL_DETAIL),
      route("GET", FX_ORDERS_ROUTE, () => ({ orders: fxOrders })),
      route("POST", FX_ORDERS_ROUTE, (options) => {
        const body = options?.body as { clientOrderId: string; from: "USD"; to: "EUR"; amount: number };
        const created: FxOrder = {
          id: fxId,
          accountId: INTL_ID,
          clientOrderId: body.clientOrderId,
          from: body.from,
          to: body.to,
          amount: body.amount,
          amountTo: null,
          rate: null,
          status: "pending",
          placedAt: "2030-05-06T14:11:00.000Z",
          filledAt: null,
        };
        fxOrders = [created];
        return created;
      }),
      route("DELETE", `${FX_ORDERS_ROUTE}/${fxId}`, () => {
        cancelledId = fxId;
        fxOrders = fxOrders.map((order) => (order.id === fxId ? { ...order, status: "cancelled" } : order));
        return fxOrders[0]!;
      }),
    ]);

    await waitFor(() => expect(screen.getByRole("button", { name: INTL_TAB_LABEL })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: INTL_TAB_LABEL }));

    fireEvent.click(await screen.findByRole("button", { name: "Đổi tiền" }));
    expect(await screen.findByText("Thực hiện ở lần cập nhật tỷ giá kế tiếp")).toBeTruthy();
    expect(await screen.findByText(/1 USD ≈/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Số tiền"), { target: { value: "1.000,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận đổi tiền" }));

    expect(await screen.findByText("Đang chờ")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hủy" }));
    await waitFor(() => expect(cancelledId).toBe(fxId));
  });
});

const MSFT_INFO: TradingInfo = { ...AAPL_INFO, symbol: "MSFT.US", contractSymbol: "MSFT.US" };

describe("TradePage opened from a US symbol (D1)", () => {
  it("initialSymbol MSFT.US opens the Quốc tế ticket on MSFT, and the base ticket keeps its default", async () => {
    renderTradePageIntl(
      [
        route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
        route("GET", `/accounts/${INTL_ID}`, () => INTL_DETAIL),
        route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
        route("GET", "/instruments/MSFT.US/trading-info", () => MSFT_INFO),
        route("GET", `/quotes?symbols=${encodeURIComponent("MSFT.US")}`, () => ({ quotes: [], session: "CONT" })),
      ],
      "MSFT.US",
    );

    const intlToggle = await screen.findByRole("button", { name: INTL_TAB_LABEL });
    await waitFor(() => expect(intlToggle.getAttribute("aria-pressed")).toBe("true"));
    expect(await screen.findByText("MSFT")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cơ sở" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Cơ sở" }).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.queryByText("MSFT")).toBeNull();
  });

  it("the S shortcut (initialSide sell) opens the US ticket on Bán", async () => {
    renderTradePageIntl(
      [
        route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
        route("GET", `/accounts/${INTL_ID}`, () => INTL_DETAIL),
        route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
        route("GET", "/instruments/MSFT.US/trading-info", () => MSFT_INFO),
        route("GET", `/quotes?symbols=${encodeURIComponent("MSFT.US")}`, () => ({ quotes: [], session: "CONT" })),
      ],
      "MSFT.US",
      "sell",
    );

    const sellButton = await screen.findByRole("button", { name: "Bán" });
    expect(sellButton.getAttribute("aria-pressed")).toBe("true");
  });
});

const TOYOTA_INFO: TradingInfo = {
  ...AAPL_INFO,
  symbol: "7203.T",
  contractSymbol: "7203.T",
  exchange: "TSE",
  priceScale: 1,
  lotSize: 100,
  us: null,
  international: {
    market: "tse",
    currency: "JPY",
    priceDivisor: 10,
    buyFeeBps: 10,
    sellFeeBps: 10,
    buyTaxBps: 0,
    mktHoldBps: 0,
    refPrice: 28_340,
    band: { ceiling: 33_300, floor: 23_340 },
  },
};

describe("TradePage opened from a TSE symbol (D1, F-31)", () => {
  it("opens the Quốc tế ticket with the yen price field and the TSE degraded banner", async () => {
    renderTradePageIntl(
      [
        route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
        route("GET", `/accounts/${INTL_ID}`, () => ({
          ...INTL_DETAIL,
          marketStatuses: { ...INTL_DETAIL.marketStatuses, tse: "degraded" as const },
        })),
        route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
        route("GET", "/instruments/7203.T/trading-info", () => TOYOTA_INFO),
        route("GET", `/quotes?symbols=${encodeURIComponent("7203.T")}`, () => ({ quotes: [], session: "CONT" })),
      ],
      "7203.T",
    );

    expect(await screen.findByLabelText("Giá (¥)")).toBeTruthy();
    expect(screen.getByText("Trần 3.330,0 · Sàn 2.334,0")).toBeTruthy();
    expect(screen.getByText("Dữ liệu thị trường Nhật (TSE) đang gián đoạn — tạm ngừng đặt lệnh mới.")).toBeTruthy();
  });
});

const DEGRADED_TEXT = /Dữ liệu thị trường Mỹ đang gián đoạn/;
const DETAIL_REFRESH_MS = 60_000;

describe("TradePage US degraded state refreshes by itself (D2)", () => {
  it("clears the banner and re-enables submit when the account detail turns open, without user action", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let marketStatus: InternationalAccountDetail["marketStatus"] = "degraded";
      renderTradePageIntl(
        [
          route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY] })),
          route("GET", `/accounts/${INTL_ID}`, () => ({ ...INTL_DETAIL, marketStatus })),
          route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
        ],
        "AAPL.US",
      );

      expect(await screen.findByText(DEGRADED_TEXT)).toBeTruthy();
      const submit = await screen.findByRole("button", { name: "Đặt lệnh" });
      expect((submit as HTMLButtonElement).disabled).toBe(true);

      marketStatus = "open";
      await vi.advanceTimersByTimeAsync(DETAIL_REFRESH_MS);

      await waitFor(() => expect(screen.queryByText(DEGRADED_TEXT)).toBeNull());
      expect((screen.getByRole("button", { name: "Đặt lệnh" }) as HTMLButtonElement).disabled).toBe(false);

      marketStatus = "degraded";
      await vi.advanceTimersByTimeAsync(DETAIL_REFRESH_MS);
      expect(await screen.findByText(DEGRADED_TEXT)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

const TSE_SEASON_ACCOUNT_ID = "88888888-8888-4888-8888-888888888888";
const TSE_SEASON_ID = "77777777-7777-4777-8777-777777777777";
const TSE_SEASON_NAV_YEN = 15_250_000;

const TSE_SEASON_SUMMARY: AccountSummary = {
  ...INTL_SUMMARY,
  id: TSE_SEASON_ACCOUNT_ID,
  purpose: "competition",
  seasonId: TSE_SEASON_ID,
  initialCash: 15_000_000,
};

const TSE_SEASON_ENTRY: MeSeasonSummary = {
  seasonId: TSE_SEASON_ID,
  accountId: TSE_SEASON_ACCOUNT_ID,
  status: "active",
  disqualifiedReason: null,
  createdAt: CREATED_AT,
  name: "Giải Tokyo",
  market: "tse",
  startsOn: "2030-05-01",
  endsOn: "2030-05-31",
  accountKind: "international",
  seasonStatus: "running",
};

const TSE_ORDER: Order = {
  ...NY_ORDER,
  accountId: TSE_SEASON_ACCOUNT_ID,
  symbol: "7203.T",
  requestedSymbol: "7203.T",
  placedAt: "2030-05-06T01:30:00.000Z", // 10:30:00 in Tokyo
};

function renderTseSeason(initialSymbol: string) {
  return renderTradePageIntl(
    [
      route("GET", "/accounts", () => ({ accounts: [BASE_SUMMARY, INTL_SUMMARY, TSE_SEASON_SUMMARY] })),
      route("GET", "/me/seasons", () => ({ entries: [TSE_SEASON_ENTRY] })),
      route("GET", `/accounts/${INTL_ID}`, () => INTL_DETAIL),
      route("GET", `/accounts/${TSE_SEASON_ACCOUNT_ID}`, () => ({
        ...INTL_DETAIL,
        id: TSE_SEASON_ACCOUNT_ID,
        wallets: [{ currency: "JPY", available: 15_000_000, held: 0 }],
        navUsdCents: null,
        season: { market: "tse", currency: "JPY", navMinor: TSE_SEASON_NAV_YEN },
      })),
      route("GET", `/accounts/${TSE_SEASON_ACCOUNT_ID}/orders`, () => ({ orders: [TSE_ORDER] })),
      route("GET", FX_ORDERS_ROUTE, () => ({ orders: [] as FxOrder[] })),
      route("GET", "/instruments/7203.T/trading-info", () => TOYOTA_INFO),
      route("GET", "/quotes?symbols=7203.T", () => ({ quotes: [], session: "CONT" })),
    ],
    initialSymbol,
  );
}

async function selectTseSeason() {
  const option = await screen.findByRole("option", { name: "Thi đấu: Giải Tokyo" });
  fireEvent.change(option.closest("select")!, { target: { value: TSE_SEASON_ACCOUNT_ID } });
}

describe("TradePage season account of one market (BR-199)", () => {
  it("shows one wallet and the yen NAV, opens on a Tokyo symbol, and offers no exchange or reset", async () => {
    renderTseSeason("AAPL.US");
    expect(await screen.findByRole("button", { name: "Đổi tiền" })).toBeTruthy();
    await selectTseSeason();

    expect(await screen.findByLabelText("Giá (¥)")).toBeTruthy();
    expect(screen.getByText(moneyText(TSE_SEASON_NAV_YEN, "JPY"))).toBeTruthy();
    expect(screen.queryByText("EUR")).toBeNull();
    expect(screen.queryByRole("button", { name: "Đổi tiền" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Đặt lại tài khoản" })).toBeNull();
    expect(await screen.findByText("10:30:00")).toBeTruthy();
  });

  it("locks the ticket on a symbol of another market and says why", async () => {
    renderTseSeason("AAPL.US");
    await selectTseSeason();
    expect(await screen.findByRole("button", { name: "Đặt lệnh" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Mã CK"), { target: { value: "AAPL.US" } });
    fireEvent.click(screen.getByRole("button", { name: "Tìm" }));

    expect(await screen.findByText(/AAPL\.US không thuộc mùa giải này\. Chỉ giao dịch mã Nhật \(TSE\) bằng JPY/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Đặt lệnh" })).toBeNull();
  });
});
