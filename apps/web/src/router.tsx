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
import { ToastProvider } from "./components/Toaster";
import { UserMenu } from "./components/UserMenu";
import { VerifyEmailBanner } from "./components/VerifyEmailBanner";
import { AccountPage } from "./pages/account/AccountPage";
import { ForgotPasswordPage } from "./pages/auth/ForgotPasswordPage";
import { LoginPage } from "./pages/auth/LoginPage";
import { RegisterPage } from "./pages/auth/RegisterPage";
import { ResetPasswordPage } from "./pages/auth/ResetPasswordPage";
import { VerifyEmailPage } from "./pages/auth/VerifyEmailPage";
import { SymbolSearch } from "./search/SymbolSearch";
import { SymbolPage } from "./pages/symbol/SymbolPage";

function AppLayout() {
  const isLanding = useRouterState({ select: (state) => state.location.pathname === "/" });
  return (
    <ToastProvider>
      <header className="flex items-center justify-between gap-3 border-b p-3">
        {isLanding ? <span /> : <SymbolSearch className="max-w-sm" />}
        <UserMenu />
      </header>
      <VerifyEmailBanner />
      <Outlet />
    </ToastProvider>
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

const tokenSearchSchema = z.object({ token: z.string().optional().catch(undefined) });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: z.object({ next: z.string().optional().catch(undefined) }),
  component: function LoginRoute() {
    return <LoginPage next={loginRoute.useSearch().next} />;
  },
});

const registerRoute = createRoute({ getParentRoute: () => rootRoute, path: "/register", component: RegisterPage });

const verifyEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/verify-email",
  validateSearch: tokenSearchSchema,
  component: function VerifyEmailRoute() {
    return <VerifyEmailPage token={verifyEmailRoute.useSearch().token} />;
  },
});

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/forgot-password",
  component: ForgotPasswordPage,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  validateSearch: tokenSearchSchema,
  component: function ResetPasswordRoute() {
    return <ResetPasswordPage token={resetPasswordRoute.useSearch().token} />;
  },
});

const accountRoute = createRoute({ getParentRoute: () => rootRoute, path: "/account", component: AccountPage });

const routeTree = rootRoute.addChildren([
  indexRoute,
  symbolRoute,
  loginRoute,
  registerRoute,
  verifyEmailRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  accountRoute,
]);

export function createAppRouter(options: { history?: RouterHistory } = {}) {
  return createRouter({ routeTree, history: options.history });
}

export const router = createAppRouter();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
