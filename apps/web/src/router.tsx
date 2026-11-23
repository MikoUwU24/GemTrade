import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useRouterState,
  stripSearchParams,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";
import { timeframeSchema } from "@gemtrade/contracts";
import { SymbolSearch } from "./search/SymbolSearch";
import { SymbolPage } from "./pages/symbol/SymbolPage";

function AppLayout() {
  const isLanding = useRouterState({ select: (state) => state.location.pathname === "/" });
  return (
    <>
      {!isLanding && (
        <header className="border-b p-3">
          <SymbolSearch className="max-w-sm" />
        </header>
      )}
      <Outlet />
    </>
  );
}

function LandingPage() {
  return (
    <main className="mx-auto mt-24 max-w-xl p-4">
      <h1 className="mb-4 text-2xl font-semibold">Tìm mã</h1>
      <SymbolSearch autoFocus className="text-lg" />
    </main>
  );
}

const rootRoute = createRootRoute({ component: AppLayout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: LandingPage,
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
