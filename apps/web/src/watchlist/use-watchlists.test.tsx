import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { ApiProvider } from "../api/context";
import { createFakeClient, problem, route } from "../auth/test-utils";
import { ToastProvider } from "../components/Toaster";
import { invalidateWatchlists, useSaveWatchlist, useWatchlists } from "./use-watchlists";
import { LIST_ID, makeWatchlist } from "./watchlist-test-utils";

function setup(routes: Parameters<typeof createFakeClient>[0]) {
  const fake = createFakeClient(routes);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    </ApiProvider>
  );
  return { ...fake, queryClient, wrapper };
}

const REFETCHED_CALLS = 2;

describe("useWatchlists", () => {
  it("loads lists under the ['watchlists'] key", async () => {
    const { wrapper, queryClient } = setup([route("GET", "/watchlists", () => ({ watchlists: [makeWatchlist()] }))]);
    const { result } = renderHook(() => useWatchlists(), { wrapper });

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(queryClient.getQueryData(["watchlists"])).toEqual(result.current.data);
  });

  it("invalidateWatchlists refetches active lists (called by the P2d socket handler)", async () => {
    let calls = 0;
    const { wrapper, queryClient } = setup([
      route("GET", "/watchlists", () => {
        calls += 1;
        return { watchlists: [] };
      }),
    ]);
    renderHook(() => useWatchlists(), { wrapper });
    await waitFor(() => expect(calls).toBe(1));

    await act(() => invalidateWatchlists(queryClient));

    expect(calls).toBe(REFETCHED_CALLS);
  });
});

describe("useSaveWatchlist", () => {
  it("sends the quoted version in If-Match and caches the saved list", async () => {
    const saved = makeWatchlist({ version: 4, symbols: ["VNM", "FPT"] });
    const { wrapper, queryClient, send } = setup([route("PUT", `/watchlists/${LIST_ID}`, () => saved)]);
    queryClient.setQueryData(["watchlists"], [makeWatchlist()]);
    const { result } = renderHook(() => useSaveWatchlist(), { wrapper });

    await act(() => result.current.mutateAsync({ watchlist: makeWatchlist(), symbols: ["VNM", "FPT"] }));

    expect(send).toHaveBeenCalledWith("PUT", `/watchlists/${LIST_ID}`, {
      body: { name: "Của tôi", symbols: ["VNM", "FPT"] },
      headers: { "If-Match": '"3"' },
    });
    expect(queryClient.getQueryData(["watchlists"])).toEqual([saved]);
  });

  it("invalidates the lists on a 412 conflict", async () => {
    const { wrapper, queryClient } = setup([
      route("PUT", `/watchlists/${LIST_ID}`, () => problem("WATCHLIST_VERSION_CONFLICT")),
    ]);
    queryClient.setQueryData(["watchlists"], [makeWatchlist()]);
    const { result } = renderHook(() => useSaveWatchlist(), { wrapper });

    act(() => result.current.mutate({ watchlist: makeWatchlist(), symbols: [] }));

    await waitFor(() => expect(queryClient.getQueryState(["watchlists"])?.isInvalidated).toBe(true));
  });
});

describe("invalidateWatchlists board rows (N-I3)", () => {
  it("also invalidates /board rows of a watchlist group, leaving exchange groups cached", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["quotes", "watchlist:11111111-1111-4111-8111-111111111111"], { quotes: [] });
    queryClient.setQueryData(["quotes", "VN30"], { quotes: [] });

    await invalidateWatchlists(queryClient);

    expect(queryClient.getQueryState(["quotes", "watchlist:11111111-1111-4111-8111-111111111111"])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(["quotes", "VN30"])?.isInvalidated).toBe(false);
  });
});
