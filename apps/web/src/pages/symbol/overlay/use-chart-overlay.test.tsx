import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { useChartOverlay } from "./use-chart-overlay";

const state = vi.hoisted(() => ({
  me: null as { id: string } | null,
  accounts: [] as { id: string; kind: "base" | "derivatives"; purpose: "personal"; periodNo: number }[],
  fetch: vi.fn(),
  events: new Map<string, () => void>(),
}));
vi.mock("../../../auth/use-me", () => ({ useMe: () => ({ me: state.me }) }));
vi.mock("../../../trading/use-trading", () => ({ useAccounts: () => ({ data: state.accounts }) }));
vi.mock("../../../trading/trading-api", () => ({ useTradingApi: () => ({ getChartOverlay: state.fetch }) }));
vi.mock("../../../realtime/RealtimeProvider", () => ({ useRealtime: () => ({ client: {
  subscribe: () => () => undefined,
  onEvent: (kind: string, callback: () => void) => { state.events.set(kind, callback); return () => state.events.delete(kind); },
  onReconnect: () => () => undefined,
} }) }));

beforeEach(() => {
  state.me = null;
  state.accounts = [];
  state.fetch.mockReset().mockResolvedValue({ accountId: "a", position: null, pendingOrders: [], conditionalOrders: [], fills: [], events: [], liquidationPrice: null });
  state.events.clear();
});

function wrapper({ children }: { readonly children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

it("does not request a private overlay for a guest", () => {
  const { result } = renderHook(() => useChartOverlay("FPT", "stock"), { wrapper });
  expect(result.current.accountId).toBeUndefined();
  expect(state.fetch).not.toHaveBeenCalled();
});

it("selects the latest personal period and refetches on order_changed", async () => {
  state.me = { id: "u" };
  state.accounts = [
    { id: "old", kind: "base", purpose: "personal", periodNo: 1 },
    { id: "new", kind: "base", purpose: "personal", periodNo: 2 },
  ];
  const { result } = renderHook(() => useChartOverlay("FPT", "stock"), { wrapper });
  await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
  expect(result.current.accountId).toBe("new");
  expect(state.fetch).toHaveBeenCalledWith({ accountId: "new", symbol: "FPT" });
  act(() => state.events.get("order_changed")?.());
  await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(state.accounts.length));
});
