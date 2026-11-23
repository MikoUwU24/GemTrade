import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  stripSearchParams,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";
import { timeframeSchema } from "@gemtrade/contracts";
import { SymbolPage } from "./pages/symbol/SymbolPage";

const rootRoute = createRootRoute({ component: Outlet });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});

const SYMBOL_SEARCH_DEFAULTS = { tf: "1D", ind: "" } as const;

// `ind` stays a raw string here: parseInd drops bad entries one by one, so a single
// invalid indicator never discards the valid ones next to it.
const symbolSearchSchema = z.object({
  tf: timeframeSchema.catch(SYMBOL_SEARCH_DEFAULTS.tf).default(SYMBOL_SEARCH_DEFAULTS.tf),
  ind: z.string().catch(SYMBOL_SEARCH_DEFAULTS.ind).default(SYMBOL_SEARCH_DEFAULTS.ind),
});

const symbolRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/symbol/$symbol",
  validateSearch: symbolSearchSchema,
  search: { middlewares: [stripSearchParams(SYMBOL_SEARCH_DEFAULTS)] },
  component: SymbolPage,
});

const routeTree = rootRoute.addChildren([indexRoute, symbolRoute]);

export function createAppRouter(options: { history?: RouterHistory } = {}) {
  return createRouter({ routeTree, history: options.history });
}

export const router = createAppRouter();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
