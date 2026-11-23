import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import { z } from "zod";
import { timeframeSchema } from "@gemtrade/contracts";

const rootRoute = createRootRoute({ component: Outlet });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});

const symbolSearchSchema = z.object({
  tf: timeframeSchema.catch("1D").default("1D"),
  ind: z.string().catch("").default(""),
});

const symbolRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/symbol/$symbol",
  validateSearch: symbolSearchSchema,
  component: () => null,
});

const routeTree = rootRoute.addChildren([indexRoute, symbolRoute]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
