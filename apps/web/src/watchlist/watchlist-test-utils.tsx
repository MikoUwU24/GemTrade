import type { Watchlist } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { ApiProvider } from "../api/context";
import { createFakeClient, type FakeRoute } from "../auth/test-utils";
import { ToastProvider } from "../components/Toaster";
import { createMarketStore } from "../realtime/market-store";
import { RealtimeProvider } from "../realtime/RealtimeProvider";
import { SymbolWatchlist } from "./SymbolWatchlist";

export const LIST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function makeWatchlist(overrides: Partial<Watchlist> & { symbols?: string[] } = {}): Watchlist {
  const { symbols = ["VNM"], ...rest } = overrides;
  return {
    id: LIST_ID,
    name: "Của tôi",
    version: 3,
    items: symbols.map((symbol, position) => ({ symbol, position, tradable: true })),
    ...rest,
  };
}

export function renderSymbolWatchlist(routes: readonly FakeRoute[]) {
  const fake = createFakeClient(routes);
  const rootRoute = createRootRoute({ component: () => <SymbolWatchlist symbol="FPT" /> });
  const symbolRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/symbol/$symbol",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([symbolRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={queryClient}>
        <RealtimeProvider store={createMarketStore()}>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </RealtimeProvider>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { ...fake, router, queryClient };
}
