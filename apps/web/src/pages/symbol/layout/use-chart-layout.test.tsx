import { DEFAULT_CHART_LAYOUT } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiError } from "../../../api/client";
import { ApiProvider } from "../../../api/context";
import { createFakeClient, route, SAMPLE_ME, type FakeRoute } from "../../../auth/test-utils";
import { ToastProvider } from "../../../components/Toaster";
import { readGuestLayout, writeGuestLayout } from "./layout-storage";
import { useChartLayout } from "./use-chart-layout";

const scope = vi.hoisted(() => ({ callback: undefined as ((id: string, version?: number) => void) | undefined }));
vi.mock("../../../realtime/RealtimeProvider", () => ({ useRealtime: () => ({ client: {
  subscribe: () => () => undefined,
  onEvent: (_kind: string, callback: (id: string, version?: number) => void) => { scope.callback = callback; return () => { scope.callback = undefined; }; },
  onReconnect: () => () => undefined,
} }) }));

const symbol = "FPT";
const path = "/chart-layouts/FPT";
const saved = { symbol, version: 1, layout: DEFAULT_CHART_LAYOUT, adjustedSince: {} };
const remote = { ...saved, version: 2, layout: { ...DEFAULT_CHART_LAYOUT, chartType: "area" } } as const;
const guest = { ...DEFAULT_CHART_LAYOUT, chartType: "line" as const };
const TICK_MS = 100;
const DEBOUNCE_MS = 500;

beforeEach(() => {
  vi.useFakeTimers();
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup(read: () => unknown, write: FakeRoute["handler"]) {
  const api = createFakeClient([route("GET", path, read), route("PUT", path, write)]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["me"], SAMPLE_ME);
  function Wrapper({ children }: { readonly children: ReactNode }) {
    return <ApiProvider client={api.client}><QueryClientProvider client={client}><ToastProvider>{children}</ToastProvider></QueryClientProvider></ApiProvider>;
  }
  return renderHook(() => useChartLayout(symbol), { wrapper: Wrapper });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

it("debounces three local edits to one versioned PUT", async () => {
  const put = vi.fn().mockReturnValue({ ...saved, version: remote.version, layout: guest });
  const { result } = setup(() => saved, put);
  await advance(0);
  for (const chartType of ["area", "heikin_ashi", "line"] as const) {
    act(() => result.current.update((layout) => ({ ...layout, chartType })));
    await advance(TICK_MS);
  }
  expect(result.current.layout.chartType).toBe("line");
  expect(put).not.toHaveBeenCalled();
  await advance(DEBOUNCE_MS);
  expect(put).toHaveBeenCalledExactlyOnceWith({ headers: { "If-Match": '"1"' }, body: guest });
});

it("reloads the server copy from a 412 response", async () => {
  const conflict = new ApiError({ status: 412, code: "CHART_LAYOUT_VERSION_CONFLICT", current: remote });
  const { result } = setup(() => saved, () => conflict);
  await advance(0);
  act(() => result.current.update(() => guest));
  await advance(DEBOUNCE_MS);
  expect(result.current.status).toBe("conflict-reloaded");
  expect(result.current.layout.chartType).toBe("area");
});

it("refetches only a newer event for this symbol", async () => {
  const read = vi.fn().mockReturnValueOnce(saved).mockReturnValue(remote);
  const { result } = setup(read, vi.fn());
  await advance(0);
  act(() => { scope.callback?.("SSI", remote.version); scope.callback?.(symbol, saved.version); });
  await advance(0);
  expect(read).toHaveBeenCalledOnce();
  act(() => { scope.callback?.(symbol, remote.version); });
  await advance(TICK_MS);
  expect(result.current.layout.chartType).toBe("area");
});

it("uploads the guest layout once on 404 and removes it after success", async () => {
  writeGuestLayout(symbol, guest);
  const put = vi.fn().mockReturnValue({ ...saved, layout: guest });
  setup(() => new ApiError({ status: 404, code: "CHART_LAYOUT_NOT_FOUND" }), put);
  await advance(DEBOUNCE_MS);
  expect(put).toHaveBeenCalledExactlyOnceWith({ body: guest });
  expect(readGuestLayout(symbol)).toBeNull();
});
