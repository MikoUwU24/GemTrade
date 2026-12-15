import type { DerivativesAccountDetail, Quote } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, type FakeRoute } from "../auth/test-utils";
import { createMarketStore } from "../realtime/market-store";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import type { WsClient } from "../realtime/ws-client";
import { DerivativesPanel } from "./DerivativesPanel";
import { renderTrading } from "./trading-test-utils";

const CONTRACT_SYMBOL = "41I1GC000";
const AT_S7_02_CASH = 60_000_000;
const AVG_PRICE = 13_000;
const LIVE_MARK_WARN = 13_200;
const LIVE_MARK_LIQUIDATE = 14_000;
const VN30_INDEX = 131_234;
const SHORT_TWO = -2;
const LONG_TWO = 2;

function makeQuote(sym: string, px: number): Quote {
  return {
    v: 1,
    sym,
    ts: 1_700_000_000_000,
    px,
    ref: px,
    ceil: 0,
    floor: 0,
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

function makeFakeWs(): { readonly client: WsClient; readonly subscribed: string[] } {
  const subscribed: string[] = [];
  const client = {
    subscribe: (channels: readonly string[]) => {
      subscribed.push(...channels);
      return () => undefined;
    },
    onEvent: () => () => undefined,
    onReconnect: () => () => undefined,
    onTick: () => () => undefined,
    onState: () => () => undefined,
    reconnect: () => undefined,
    destroy: () => undefined,
  } as unknown as WsClient;
  return { client, subscribed };
}

function makeDetail(
  overrides: Partial<DerivativesAccountDetail> = {},
): DerivativesAccountDetail {
  return {
    kind: "derivatives",
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    status: "active",
    periodNo: 1,
    initialCash: 500_000_000,
    cash: { balance: AT_S7_02_CASH },
    margin: {
      netAsset: AT_S7_02_CASH,
      unrealizedPnl: 0,
      marginInUse: 44_200_000,
      marginAvailable: 15_800_000,
    },
    positions: [
      {
        symbol: CONTRACT_SYMBOL,
        netQuantity: SHORT_TWO,
        avgPrice: AVG_PRICE,
        lastSettlePrice: null,
        markPrice: AVG_PRICE,
        unrealizedPnl: 0,
      },
    ],
    ...overrides,
  };
}

function renderPanel(
  detail: DerivativesAccountDetail,
  quotes: readonly Quote[] = [],
  options?: { readonly canTrade?: boolean; readonly routes?: readonly FakeRoute[] },
) {
  const store = createMarketStore();
  store.seedQuotes(quotes);
  const ws = makeFakeWs();
  renderTrading(
    <RealtimeProvider client={ws.client} store={store}>
      <DerivativesPanel account={detail} canTrade={options?.canTrade} />
    </RealtimeProvider>,
    options?.routes ?? [],
  );
  return { store, ws };
}

afterEach(() => {
  cleanup();
});

describe("DerivativesPanel AT-S7-02 warn & liquidate", () => {
  it("renders vi-VN prices, short quantity, unrealized P&L, basis, and warning badge for AT-S7-02 warn case", () => {
    const { ws } = renderPanel(makeDetail(), [
      makeQuote(CONTRACT_SYMBOL, LIVE_MARK_WARN),
      makeQuote("VN30", VN30_INDEX),
    ]);

    expect(ws.subscribed).toContain(`q:${CONTRACT_SYMBOL}`);
    expect(ws.subscribed).toContain("idx:VN30");

    expect(screen.getByText("Tài sản ròng")).toBeTruthy();
    expect(screen.getByText("Ký quỹ đang dùng")).toBeTruthy();
    expect(screen.getByText("Ký quỹ khả dụng")).toBeTruthy();
    expect(screen.getByText("Tỷ lệ sử dụng ký quỹ")).toBeTruthy();

    expect(screen.getByText("56.000.000 đ")).toBeTruthy();
    expect(screen.getByText("44.880.000 đ")).toBeTruthy();
    expect(screen.getByText("11.120.000 đ")).toBeTruthy();

    expect(screen.getByText("−2 (Short)")).toBeTruthy();
    expect(screen.getByText("1.300,0")).toBeTruthy();
    expect(screen.getByText("1.320,0")).toBeTruthy();
    expect(screen.getByText("7,7")).toBeTruthy();
    expect(screen.getByText("−4.000.000")).toBeTruthy();

    const badge = screen.getByTestId("margin-utilization-badge");
    expect(badge.textContent).toBe("80,1%");
    expect(badge.getAttribute("data-risk-level")).toBe("warn");
    expect(badge.className).toContain("warn");
  });

  it("renders danger style when utilization reaches liquidate level", () => {
    renderPanel(makeDetail(), [makeQuote(CONTRACT_SYMBOL, LIVE_MARK_LIQUIDATE)]);

    const badge = screen.getByTestId("margin-utilization-badge");
    expect(badge.textContent).toBe("119,0%");
    expect(badge.getAttribute("data-risk-level")).toBe("liquidate");
    expect(badge.className).toContain("down");
  });
});

describe("DerivativesPanel long & empty states", () => {
  it("renders long quantity label with + sign", () => {
    renderPanel(
      makeDetail({
        positions: [
          {
            symbol: CONTRACT_SYMBOL,
            netQuantity: LONG_TWO,
            avgPrice: AVG_PRICE,
            lastSettlePrice: 13_100,
            markPrice: LIVE_MARK_WARN,
            unrealizedPnl: 2_000_000,
          },
        ],
      }),
    );

    expect(screen.getByText("+2 (Long)")).toBeTruthy();
    expect(screen.getByText("1.310,0")).toBeTruthy();
    expect(screen.getByText("+2.000.000")).toBeTruthy();
  });

  it("renders empty state when there are no positions", () => {
    renderPanel(
      makeDetail({
        positions: [],
        margin: {
          netAsset: AT_S7_02_CASH,
          unrealizedPnl: 0,
          marginInUse: 0,
          marginAvailable: AT_S7_02_CASH,
        },
      }),
    );

    expect(screen.getByText("Chưa có vị thế")).toBeTruthy();
    const badge = screen.getByTestId("margin-utilization-badge");
    expect(badge.textContent).toBe("0,0%");
    expect(badge.getAttribute("data-risk-level")).toBe("ok");
  });
});

describe("DerivativesPanel conditional protection (F-26)", () => {
  it("a short position offers 'Cắt lỗ / chốt lời' and opens the form to buy 2 to close", () => {
    renderPanel(makeDetail(), [], { canTrade: true });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Đặt cắt lỗ / chốt lời ${CONTRACT_SYMBOL}`) }));
    const form = screen.getByRole("form", { name: /Đặt cắt lỗ \/ chốt lời/ });
    expect(within(form).getByText("Mua đóng vị thế")).toBeTruthy();
    expect(within(form).getByDisplayValue("2")).toBeTruthy();
  });

  it("a long position opens the form to sell 2 to close", () => {
    renderPanel(
      makeDetail({
        positions: [
          {
            symbol: CONTRACT_SYMBOL,
            netQuantity: LONG_TWO,
            avgPrice: AVG_PRICE,
            lastSettlePrice: 13_100,
            markPrice: LIVE_MARK_WARN,
            unrealizedPnl: 2_000_000,
          },
        ],
      }),
      [],
      { canTrade: true },
    );
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Đặt cắt lỗ / chốt lời ${CONTRACT_SYMBOL}`) }));
    const form = screen.getByRole("form", { name: /Đặt cắt lỗ \/ chốt lời/ });
    expect(within(form).getByText("Bán đóng vị thế")).toBeTruthy();
    expect(within(form).getByDisplayValue("2")).toBeTruthy();
  });

  it("hides the action without canTrade", () => {
    renderPanel(makeDetail());
    expect(screen.queryByRole("button", { name: /Đặt cắt lỗ/ })).toBeNull();
  });
});

describe("DerivativesPanel form lifecycle", () => {
  it("closes the open ConditionalOrderForm when canTrade becomes false and resets form when position side flips", () => {
    const store = createMarketStore();
    const ws = makeFakeWs();
    const fake = createFakeClient([]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderWith = (detail: DerivativesAccountDetail, canTrade: boolean) => (
      <ApiProvider client={fake.client}>
        <QueryClientProvider client={queryClient}>
          <RealtimeProvider client={ws.client} store={store}>
            <DerivativesPanel account={detail} canTrade={canTrade} />
          </RealtimeProvider>
        </QueryClientProvider>
      </ApiProvider>
    );
    const { rerender } = render(renderWith(makeDetail(), true));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`Đặt cắt lỗ / chốt lời ${CONTRACT_SYMBOL}`) }));
    expect(screen.getByText("Mua đóng vị thế")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Khối lượng"), { target: { value: "99" } });

    rerender(renderWith(makeDetail({ positions: [{ symbol: CONTRACT_SYMBOL, netQuantity: LONG_TWO, avgPrice: AVG_PRICE, lastSettlePrice: 13_100, markPrice: LIVE_MARK_WARN, unrealizedPnl: 2_000_000 }] }), true));
    expect(screen.getByText("Bán đóng vị thế")).toBeTruthy();
    expect((screen.getByLabelText("Khối lượng") as HTMLInputElement).value).toBe("2");

    rerender(renderWith(makeDetail(), false));
    expect(screen.queryByRole("form", { name: /Đặt cắt lỗ \/ chốt lời/ })).toBeNull();
  });
});
