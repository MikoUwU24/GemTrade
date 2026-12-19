import type { InternationalAccountDetail, QuoteWithFreshness } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../../api/context";
import { createFakeClient, route } from "../../auth/test-utils";
import { ToastProvider } from "../../components/Toaster";
import { formatMoney } from "../../format/money";
import { createMarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import type { WsClient } from "../../realtime/ws-client";
import { WalletsPanel } from "./WalletsPanel";

const INTL_ID = "11111111-2222-4333-8444-555555555555";
const USD_CENTS = 9_500_000;
const EUR_CENTS = 123_450;
const GBP_CENTS = 50_000;
const JPY_YEN = 15_000;
const NAV_USD_CENTS = 10_200_000;
const AAPL_AVG_COST = 20_000;
const AAPL_LAST_PX = 21_500;
const BRK_LOST_PX = 46_000;
const VOD_QTY = 3;
const VOD_AVG_COST_PENCE = 1_240;
const VOD_PX = 123_450; // 1 234,50 GBX in hundredths of a penny
const VOD_VALUE_PENCE = 3_703; // floor(3 x 123 450 / 100)

const SAMPLE_DETAIL: InternationalAccountDetail = {
  kind: "international",
  id: INTL_ID,
  status: "active",
  periodNo: 1,
  initialCash: 10_000_000,
  wallets: [
    { currency: "USD", available: USD_CENTS, held: 10_000 },
    { currency: "EUR", available: EUR_CENTS, held: 0 },
    { currency: "GBP", available: GBP_CENTS, held: 0 },
    { currency: "JPY", available: JPY_YEN, held: 0 },
  ],
  navUsdCents: NAV_USD_CENTS,
  positions: [
    {
      symbol: "AAPL.US",
      kind: "stock",
      instrumentStatus: "listed",
      available: 5,
      held: 0,
      pending: 0,
      pendingLots: [],
      avgCost: AAPL_AVG_COST,
      lastClose: AAPL_AVG_COST,
      lastTradingDate: null,
    },
    {
      symbol: "BRK.B.US",
      kind: "stock",
      instrumentStatus: "listed",
      available: 2,
      held: 0,
      pending: 0,
      pendingLots: [],
      avgCost: 45_000,
      lastClose: 45_000,
      lastTradingDate: null,
    },
  ],
  marketStatus: "open",
  marketStatuses: { us: "open", xetra: "open", lse: "open", paris: "open", tse: "open" },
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

function makeQuote(symbol: string, px: number, freshness: QuoteWithFreshness["freshness"]): QuoteWithFreshness {
  return {
    v: 1,
    sym: symbol,
    ts: 1_763_620_200_000,
    px,
    ref: px,
    ceil: 0,
    floor: 0,
    open: px,
    high: px,
    low: px,
    chg: 0,
    chgPct: 0,
    vol: 1000,
    bid: [],
    ask: [],
    session: "CONT",
    freshness,
  };
}

function renderPanel(detail: InternationalAccountDetail, quotes: readonly QuoteWithFreshness[], onOpenFx = vi.fn()) {
  const store = createMarketStore();
  const fake = createFakeClient([
    route("GET", `/quotes?symbols=${encodeURIComponent(detail.positions.map((position) => position.symbol).join(","))}`, () => ({
      quotes,
      session: "CONT",
    })),
  ]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={FAKE_WS} store={store}>
          <ToastProvider>
            <WalletsPanel account={detail} onOpenFx={onOpenFx} />
          </ToastProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { store, onOpenFx };
}

const moneyText = (amountMinor: number, currency: "USD" | "EUR" | "GBP" | "JPY") =>
  formatMoney(amountMinor, currency).replaceAll("\u00a0", " ");

afterEach(cleanup);

describe("WalletsPanel", () => {
  it("renders all 4 wallets, NAV in USD, Đổi tiền button, and US positions with freshness", async () => {
    const onOpenFx = vi.fn();
    renderPanel(
      SAMPLE_DETAIL,
      [
        makeQuote("AAPL.US", AAPL_LAST_PX, { class: "delayed", asOf: "2030-01-07T14:30:00.000Z" }),
        makeQuote("BRK.B.US", BRK_LOST_PX, { class: "lost", asOf: "2030-01-07T14:30:00.000Z" }),
      ],
      onOpenFx,
    );

    expect(screen.getByText(moneyText(NAV_USD_CENTS, "USD"))).toBeTruthy();
    expect(screen.getByText(moneyText(USD_CENTS, "USD"))).toBeTruthy();
    expect(screen.getByText(moneyText(EUR_CENTS, "EUR"))).toBeTruthy();
    expect(screen.getByText(moneyText(GBP_CENTS, "GBP"))).toBeTruthy();
    expect(screen.getByText(moneyText(JPY_YEN, "JPY"))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Đổi tiền" }));
    expect(onOpenFx).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(screen.getByText(moneyText(AAPL_LAST_PX, "USD"))).toBeTruthy());
    expect(screen.getByText("AAPL")).toBeTruthy();
    expect(screen.getByText("BRK.B")).toBeTruthy();
    expect(screen.getByText(/^Trễ.* · giá lúc /)).toBeTruthy();
    expect(screen.getByText("Mất dữ liệu")).toBeTruthy();
    expect(screen.queryByText(moneyText(BRK_LOST_PX, "USD"))).toBeNull();
  });

  it("prices an LSE position in GBX and values it in pence of the GBP wallet (D3)", async () => {
    const vodDetail: InternationalAccountDetail = {
      ...SAMPLE_DETAIL,
      positions: [
        { ...SAMPLE_DETAIL.positions[0]!, symbol: "VOD.L", available: VOD_QTY, avgCost: VOD_AVG_COST_PENCE },
      ],
    };
    renderPanel(vodDetail, [makeQuote("VOD.L", VOD_PX, { class: "delayed", asOf: "2030-01-07T14:30:00.000Z" })]);

    await waitFor(() => expect(screen.getByText(/1\.234,50\sGBX/u)).toBeTruthy());
    expect(screen.getByText("VOD")).toBeTruthy();
    expect(screen.getByText(moneyText(VOD_AVG_COST_PENCE, "GBP"))).toBeTruthy();
    expect(screen.getByText(moneyText(VOD_VALUE_PENCE, "GBP"))).toBeTruthy();
    expect(screen.getByText(/giờ sàn/u)).toBeTruthy();
  });
});
