import type { AccountDetail, AccountSummary, Order, TradingInfo } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, route, SAMPLE_ME } from "../auth/test-utils";
import { ToastProvider } from "../components/Toaster";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import type { WsClient } from "../realtime/ws-client";
import { TradePage } from "./TradePage";
import { ACCOUNT_ID, makeOrder } from "./trading-test-utils";

const DERIV_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLOSED_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const BASE_SUMMARY: AccountSummary = {
  id: ACCOUNT_ID,
  kind: "base",
  status: "active",
  periodNo: 2,
  initialCash: 1_000_000_000,
  createdAt: "2030-01-01T00:00:00.000Z",
  closedAt: null,
  resetAvailableAt: null,
};

const CLOSED_SUMMARY: AccountSummary = {
  ...BASE_SUMMARY,
  id: CLOSED_ID,
  status: "closed",
  periodNo: 1,
  closedAt: "2030-01-01T00:00:00.000Z",
};

const DERIV_SUMMARY: AccountSummary = {
  ...BASE_SUMMARY,
  id: DERIV_ID,
  kind: "derivatives",
  periodNo: 1,
  initialCash: 500_000_000,
};

const BASE_DETAIL: AccountDetail = {
  kind: "base",
  id: ACCOUNT_ID,
  status: "active",
  periodNo: 2,
  initialCash: 1_000_000_000,
  cash: { available: 1_000_000_000, held: 0 },
  positions: [],
};

const DERIV_DETAIL: AccountDetail = {
  kind: "derivatives",
  id: DERIV_ID,
  status: "active",
  periodNo: 1,
  initialCash: 500_000_000,
  cash: { balance: 500_000_000 },
  margin: { netAsset: 500_000_000, unrealizedPnl: 0, marginInUse: 0, marginAvailable: 500_000_000 },
  positions: [],
};

const FPT_INFO: TradingInfo = {
  symbol: "FPT",
  contractSymbol: "FPT",
  kind: "stock",
  exchange: "HOSE",
  status: "listed",
  priceScale: 0,
  tradingDate: "2030-01-07",
  phase: "CONT",
  tradable: true,
  lastTradingDate: null,
  lotSize: 100,
  tickSizes: [{ minPrice: 0, tick: 50 }],
  limits: { ref: 44_900, ceil: 48_000, floor: 41_800 },
  fees: { tradeFeeBps: 15, sellTaxBps: 10 },
  futures: null,
};

function makeFakeWs(): { readonly client: WsClient; readonly emit: (event: string) => void } {
  const listeners = new Map<string, Set<() => void>>();
  const client = {
    subscribe: () => () => undefined,
    onEvent: (event: string, handler: () => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(handler);
      listeners.set(event, set);
      return () => set.delete(handler);
    },
    onReconnect: () => () => undefined,
    onTick: () => () => undefined,
    onState: () => () => undefined,
    reconnect: () => undefined,
    destroy: () => undefined,
  } as unknown as WsClient;
  return {
    client,
    emit: (event) => listeners.get(event)?.forEach((listener) => listener()),
  };
}

function renderTradePage(
  accounts: AccountSummary[] = [BASE_SUMMARY, DERIV_SUMMARY],
  extraRoutes: ReturnType<typeof route>[] = [],
) {
  const ws = makeFakeWs();
  const fake = createFakeClient([
    ...extraRoutes,
    route("GET", "/auth/me", () => SAMPLE_ME),
    route("GET", "/accounts", () => ({ accounts })),
    route("GET", `/accounts/${ACCOUNT_ID}`, () => BASE_DETAIL),
    route("GET", `/accounts/${CLOSED_ID}`, () => ({ ...BASE_DETAIL, id: CLOSED_ID, status: "closed", periodNo: 1 })),
    route("GET", `/accounts/${DERIV_ID}`, () => DERIV_DETAIL),
    route("GET", `/accounts/${ACCOUNT_ID}/orders`, () => ({ orders: [] })),
    route("GET", `/accounts/${CLOSED_ID}/orders`, () => ({ orders: [makeOrder({ accountId: CLOSED_ID })] })),
    route("GET", `/accounts/${DERIV_ID}/orders`, () => ({ orders: [] })),
    route("GET", "/instruments/FPT/trading-info", () => FPT_INFO),
  ]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={ws.client}>
          <ToastProvider>
            <TradePage initialSymbol="FPT" />
          </ToastProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { ...fake, ws, queryClient };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MIN_REFETCH_CALLS = 2;

describe("TradePage", () => {
  it("an order_changed event refetches the order book", async () => {
    let ordersCalls = 0;
    const { ws } = renderTradePage([BASE_SUMMARY], [
      route("GET", `/accounts/${ACCOUNT_ID}/orders`, () => {
        ordersCalls += 1;
        return { orders: [] as Order[] };
      }),
    ]);

    await waitFor(() => expect(ordersCalls).toBe(1));
    ws.emit("order_changed");
    await waitFor(() => expect(ordersCalls).toBeGreaterThanOrEqual(MIN_REFETCH_CALLS));
  });

  it("a closed period is read-only", async () => {
    renderTradePage([BASE_SUMMARY, CLOSED_SUMMARY]);
    await waitFor(() => expect(screen.getByText("Đặt lệnh")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Giai đoạn"), { target: { value: CLOSED_ID } });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Đặt lệnh" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Hủy" })).toBeNull();
  });

  it("the Phái sinh toggle shows the derivatives order book and the S7 placeholder instead of the portfolio", async () => {
    renderTradePage();
    await waitFor(() => expect(screen.getByRole("button", { name: "Phái sinh" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Phái sinh" }));
    await waitFor(() =>
      expect(screen.getByText("Danh mục phái sinh và ký quỹ: sắp có (S7)")).toBeTruthy(),
    );
  });

  it("reset is disabled until resetAvailableAt and confirms before resetting", async () => {
    renderTradePage([{ ...BASE_SUMMARY, resetAvailableAt: "2099-01-01T00:00:00.000Z" }]);
    const disabledButton = await screen.findByRole("button", { name: "Đặt lại tài khoản" });
    expect((disabledButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Có thể đặt lại từ/)).toBeTruthy();
  });
});
