import type { Order } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { ApiProvider } from "../api/context";
import { createFakeClient, type FakeRoute } from "../auth/test-utils";
import { ToastProvider } from "../components/Toaster";

export const ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ORDER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

export function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: ORDER_ID,
    accountId: ACCOUNT_ID,
    clientOrderId: "client-1",
    symbol: "FPT",
    requestedSymbol: "FPT",
    side: "buy",
    type: "LO",
    quantity: 100,
    filledQuantity: 0,
    limitPrice: 44_500,
    status: "open",
    placedAt: "2030-01-07T02:20:30.000Z",
    eligibleFrom: "2030-01-07T02:21:00.000Z",
    tradingDate: "2030-01-07",
    ...overrides,
  };
}

export function renderTrading(ui: ReactNode, routes: readonly FakeRoute[]) {
  const fake = createFakeClient(routes);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>{ui}</ToastProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { ...fake, queryClient };
}
