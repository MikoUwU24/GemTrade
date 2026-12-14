import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMarketStore } from "../realtime/market-store";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import type { WsClient } from "../realtime/ws-client";
import { useOrderEvents } from "./use-trading";

const USER_ID = "00000000-0000-4000-8000-000000000001";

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
  return { client, emit: (event) => listeners.get(event)?.forEach((listener) => listener()) };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useOrderEvents", () => {
  it("refreshes FX orders and wallet balances when an FX order fills or expires (BR-189)", () => {
    const ws = makeFakeWs();
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider client={ws.client} store={createMarketStore()}>
          {children}
        </RealtimeProvider>
      </QueryClientProvider>
    );
    renderHook(() => useOrderEvents(USER_ID), { wrapper });

    ws.emit("fx_order_changed");

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        ["trading", "fx-orders"],
        ["trading", "account"],
        ["trading", "accounts"],
      ]),
    );
  });
});
