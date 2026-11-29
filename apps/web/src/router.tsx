import { useCallback } from "react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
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
import { RequireAuth } from "./auth/RequireAuth";
import { AccountPage } from "./pages/account/AccountPage";
import { ForgotPasswordPage } from "./pages/auth/ForgotPasswordPage";
import { LoginPage } from "./pages/auth/LoginPage";
import { RegisterPage } from "./pages/auth/RegisterPage";
import { ResetPasswordPage } from "./pages/auth/ResetPasswordPage";
import { VerifyEmailPage } from "./pages/auth/VerifyEmailPage";
import { BoardPage } from "./pages/board/BoardPage";
import { SymbolSearch } from "./search/SymbolSearch";
import { SymbolPage } from "./pages/symbol/SymbolPage";
import { TradePage } from "./trading/TradePage";

function AppLayout() {
  const isLanding = useRouterState({ select: (state) => state.location.pathname === "/" });
  return (
    <ToastProvider>
      <header className="flex items-center justify-between gap-3 border-b p-3">
        <div className="flex flex-1 items-center gap-4">
          <Link to="/board" className="text-sm font-medium hover:underline">
            Bảng giá
          </Link>
          <Link to="/trade" className="text-sm font-medium hover:underline">
            Giao dịch
          </Link>
          {isLanding ? null : <SymbolSearch className="max-w-sm" />}
        </div>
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

const BOARD_SEARCH_DEFAULTS = { group: "VN30" } as const;
const boardSearchSchema = z.object({
  group: z.string().catch(BOARD_SEARCH_DEFAULTS.group).default(BOARD_SEARCH_DEFAULTS.group),
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/board",
  validateSearch: boardSearchSchema,
  search: { middlewares: [stripSearchParams(BOARD_SEARCH_DEFAULTS)] },
  component: function BoardRoute() {
    const { group } = boardRoute.useSearch();
    const navigate = boardRoute.useNavigate();
    const handleGroupChange = useCallback(
      (nextGroup: string) => void navigate({ search: { group: nextGroup } }),
      [navigate],
    );
    return <BoardPage group={group} onGroupChange={handleGroupChange} />;
  },
});

const tradeSearchSchema = z.object({
  symbol: z.string().optional(),
});

const tradeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/trade",
  validateSearch: tradeSearchSchema,
  component: function TradeRoute() {
    const { symbol } = tradeRoute.useSearch();
    const navigate = tradeRoute.useNavigate();
    const handleBaseSymbolChange = useCallback(
      (nextSymbol: string) => void navigate({ search: { symbol: nextSymbol }, replace: true }),
      [navigate],
    );
    return (
      <RequireAuth>
        <TradePage initialSymbol={symbol} onBaseSymbolChange={handleBaseSymbolChange} />
      </RequireAuth>
    );
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  boardRoute,
  symbolRoute,
  tradeRoute,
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
