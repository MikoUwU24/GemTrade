import { lazy, Suspense, useCallback } from "react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
  Outlet,
  redirect,
  stripSearchParams,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";
import { INTERNATIONAL_MARKET_IDS, INTERNATIONAL_MARKETS, timeframeSchema } from "@gemtrade/contracts";
import { AppFooter } from "./components/AppFooter";
import { AppHeader } from "./components/AppHeader";
import { ToastProvider } from "./components/Toaster";
import { NotFoundPage } from "./components/NotFoundPage";
import { VerifyEmailBanner } from "./components/VerifyEmailBanner";
import { OnboardingTour } from "./onboarding/OnboardingTour";
import { OnboardingProvider } from "./onboarding/use-onboarding";
import { GlobalShortcuts } from "./shortcuts/GlobalShortcuts";
import { ShortcutProvider } from "./shortcuts/shortcut-context";
import { RequireAuth } from "./auth/RequireAuth";
import { IndexRoute } from "./IndexRoute";
import { AccountPage } from "./pages/account/AccountPage";
import { AlertsPage } from "./pages/alerts/AlertsPage";
import { BacktestPage } from "./pages/backtest/BacktestPage";
import { BacktestResultPage } from "./pages/backtest/BacktestResultPage";
import { ForgotPasswordPage } from "./pages/auth/ForgotPasswordPage";
import { LoginPage } from "./pages/auth/LoginPage";
import { RegisterPage } from "./pages/auth/RegisterPage";
import { ResetPasswordPage } from "./pages/auth/ResetPasswordPage";
import { VerifyEmailPage } from "./pages/auth/VerifyEmailPage";
import { BoardPage } from "./pages/board/BoardPage";
import { CalendarPage, type CalendarSearch } from "./pages/calendar/CalendarPage";
import { monthOf, weekOf } from "./pages/calendar/calendar-grid";
import { blogCategorySchema, calendarScopeSchema, newsRegionSchema } from "@gemtrade/contracts";
import { DashboardPage } from "./pages/dashboard/DashboardPage";
import { JournalPage } from "./pages/journal/JournalPage";
import { LeaderboardPage } from "./pages/leaderboard/LeaderboardPage";
import { InternationalMarketPage } from "./pages/market/InternationalMarketPage";
import { MarketPage } from "./pages/market/MarketPage";
import { NewsPage } from "./pages/news/NewsPage";
import { AuthorPage } from "./pages/blog/AuthorPage";
import { BlogListPage, type BlogListSearch } from "./pages/blog/BlogListPage";
import { BlogPostPage } from "./pages/blog/BlogPostPage";
import { LearnPage } from "./pages/learn/LearnPage";
import { IndexStrip } from "./market/IndexStrip";
import { NotificationsPage } from "./pages/notifications/NotificationsPage";
import { ScreenerPage } from "./pages/screener/ScreenerPage";
import {
  SCREENER_SEARCH_DEFAULTS,
  screenerSearchSchema,
  screenQueryToSearch,
  searchToScreenQuery,
} from "./pages/screener/screener-search";
import { SeasonDetailPage } from "./pages/seasons/SeasonDetailPage";
import { SeasonsPage } from "./pages/seasons/SeasonsPage";
import { SymbolPage } from "./pages/symbol/SymbolPage";
import { TermsPage } from "./pages/terms/TermsPage";
import { TradePage } from "./trading/TradePage";
import type { ScreenQuery } from "@gemtrade/contracts";

const LazyAdminSeasonsPage = lazy(async () => {
  const adminModule = await import("./pages/admin/seasons/AdminSeasonsPage");
  return { default: adminModule.AdminSeasonsPage };
});

const LazyAdminBlogPage = lazy(async () => {
  const adminModule = await import("./pages/admin/blog/AdminBlogPage");
  return { default: adminModule.AdminBlogPage };
});

const LazyAdminNewsPage = lazy(async () => {
  const adminModule = await import("./pages/admin/news/AdminNewsPage");
  return { default: adminModule.AdminNewsPage };
});

const LazyMyPostsPage = lazy(async () => {
  const myPostsModule = await import("./pages/my-posts/MyPostsPage");
  return { default: myPostsModule.MyPostsPage };
});

function AppLayout() {
  return (
    <ToastProvider>
      <ShortcutProvider>
      <OnboardingProvider>
      <GlobalShortcuts />
      <OnboardingTour />
      <div className="flex min-h-screen flex-col">
        <AppHeader />
        <IndexStrip />
        <VerifyEmailBanner />
        <div className="flex-1">
          <Outlet />
        </div>
        <AppFooter />
      </div>
      </OnboardingProvider>
      </ShortcutProvider>
    </ToastProvider>
  );
}

const rootRoute = createRootRoute({ component: AppLayout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: IndexRoute,
});

const marketRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/market",
  component: MarketPage,
});

const marketVnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/market/vn",
  beforeLoad: () => {
    throw redirect({ to: "/market", replace: true });
  },
});

const marketUsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/market/us",
  component: () => <InternationalMarketPage market="us" />,
});

const marketJpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/market/jp",
  component: () => <InternationalMarketPage market="tse" />,
});

const marketEuIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/market/eu",
  beforeLoad: () => {
    throw redirect({ to: "/market/eu/$exchange", params: { exchange: "xetra" }, replace: true });
  },
});

const EU_MARKETS = INTERNATIONAL_MARKET_IDS.filter((market) => INTERNATIONAL_MARKETS[market].newsRegion === "eu");

const marketEuRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/market/eu/$exchange",
  beforeLoad: ({ params }) => {
    if (!EU_MARKETS.some((market) => market === params.exchange)) throw notFound();
  },
  component: function MarketEuRoute() {
    const { exchange } = marketEuRoute.useParams();
    const market = EU_MARKETS.find((candidate) => candidate === exchange);
    // Keyed so sort, filter and page of one exchange never carry over to the next.
    return market === undefined ? null : <InternationalMarketPage key={market} market={market} />;
  },
});

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/dashboard",
  component: function DashboardRoute() {
    return (
      <RequireAuth>
        <DashboardPage />
      </RequireAuth>
    );
  },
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

const termsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/terms", component: TermsPage });
const learnRoute = createRoute({ getParentRoute: () => rootRoute, path: "/learn", component: LearnPage });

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
  side: z.enum(["buy", "sell"]).optional().catch(undefined),
});

const tradeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/trade",
  validateSearch: tradeSearchSchema,
  component: function TradeRoute() {
    const { symbol, side } = tradeRoute.useSearch();
    const navigate = tradeRoute.useNavigate();
    const handleBaseSymbolChange = useCallback(
      (nextSymbol: string) => void navigate({ search: { symbol: nextSymbol }, replace: true }),
      [navigate],
    );
    return (
      <RequireAuth>
        <TradePage initialSymbol={symbol} initialSide={side} onBaseSymbolChange={handleBaseSymbolChange} />
      </RequireAuth>
    );
  },
});

const journalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/journal",
  component: function JournalRoute() {
    return (
      <RequireAuth>
        <JournalPage />
      </RequireAuth>
    );
  },
});

const notificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/notifications",
  component: function NotificationsRoute() {
    return (
      <RequireAuth>
        <NotificationsPage />
      </RequireAuth>
    );
  },
});

const alertsSearchSchema = z.object({
  symbol: z.string().optional().catch(undefined),
});

const alertsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/alerts",
  validateSearch: alertsSearchSchema,
  component: function AlertsRoute() {
    const { symbol } = alertsRoute.useSearch();
    return (
      <RequireAuth>
        <AlertsPage initialSymbol={symbol} />
      </RequireAuth>
    );
  },
});

const screenerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/screener",
  validateSearch: screenerSearchSchema,
  search: { middlewares: [stripSearchParams(SCREENER_SEARCH_DEFAULTS)] },
  component: function ScreenerRoute() {
    const search = screenerRoute.useSearch();
    const navigate = screenerRoute.useNavigate();
    const query = searchToScreenQuery(search);
    const handleQueryChange = useCallback(
      (next: ScreenQuery) => void navigate({ search: screenQueryToSearch(next) }),
      [navigate],
    );
    return <ScreenerPage query={query} onQueryChange={handleQueryChange} />;
  },
});

const backtestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/backtest",
  component: function BacktestRoute() {
    return (
      <RequireAuth>
        <BacktestPage />
      </RequireAuth>
    );
  },
});

const backtestResultRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/backtest/$id",
  component: function BacktestResultRoute() {
    const { id } = backtestResultRoute.useParams();
    return (
      <RequireAuth>
        <BacktestResultPage id={id} />
      </RequireAuth>
    );
  },
});

const seasonsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/seasons",
  component: SeasonsPage,
});

const seasonDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/seasons/$id",
  component: function SeasonDetailRoute() {
    const { id } = seasonDetailRoute.useParams();
    return <SeasonDetailPage id={id} />;
  },
});

const leaderboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leaderboard",
  component: LeaderboardPage,
});

const adminSeasonsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/seasons",
  component: function AdminSeasonsRoute() {
    return (
      <RequireAuth>
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Đang tải...</p>}>
          <LazyAdminSeasonsPage />
        </Suspense>
      </RequireAuth>
    );
  },
});

const adminNewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/news",
  component: function AdminNewsRoute() {
    return (
      <RequireAuth>
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Đang tải...</p>}>
          <LazyAdminNewsPage />
        </Suspense>
      </RequireAuth>
    );
  },
});

const adminBlogRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/blog",
  component: function AdminBlogRoute() {
    return (
      <RequireAuth>
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Đang tải...</p>}>
          <LazyAdminBlogPage />
        </Suspense>
      </RequireAuth>
    );
  },
});

const blogSearchSchema = z.object({
  tab: z.literal("community").optional().catch(undefined),
  category: blogCategorySchema.optional().catch(undefined),
  sort: z.literal("popular").optional().catch(undefined),
});

const blogRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/blog",
  validateSearch: blogSearchSchema,
  component: function BlogRoute() {
    const search = blogRoute.useSearch();
    const navigate = blogRoute.useNavigate();
    const handleSearchChange = useCallback(
      (next: BlogListSearch) => void navigate({ search: next, replace: true }),
      [navigate],
    );
    return <BlogListPage search={search} onSearchChange={handleSearchChange} />;
  },
});

const blogPostRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/blog/$slug",
  component: function BlogPostRoute() {
    const { slug } = blogPostRoute.useParams();
    return <BlogPostPage slug={slug} />;
  },
});

const authorRoute = createRoute({
  getParentRoute: () => rootRoute,
  // Not under /blog: the edge proxy sends every /blog/* path to the SEO post page.
  path: "/authors/$publicId",
  component: function AuthorRoute() {
    const { publicId } = authorRoute.useParams();
    return <AuthorPage publicId={publicId} />;
  },
});

const myPostsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/my-posts",
  component: function MyPostsRoute() {
    return (
      <RequireAuth>
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Đang tải...</p>}>
          <LazyMyPostsPage />
        </Suspense>
      </RequireAuth>
    );
  },
});

const VN_DATE_FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" });
const isoMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

// Defaults are read at parse time so "today" follows the VN calendar, not the build date.
const calendarSearchSchema = z.object({
  view: z.enum(["month", "week"]).catch("month").default("month"),
  month: isoMonth.optional().catch(undefined),
  week: z.iso.date().optional().catch(undefined),
  scope: calendarScopeSchema.catch("all").default("all"),
});

function resolveCalendarSearch(search: z.infer<typeof calendarSearchSchema>): CalendarSearch {
  const today = VN_DATE_FORMAT.format(new Date());
  return {
    view: search.view,
    month: search.month ?? monthOf(today),
    week: weekOf(search.week ?? today),
    scope: search.scope,
  };
}

const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  validateSearch: calendarSearchSchema,
  component: function CalendarRoute() {
    const search = resolveCalendarSearch(calendarRoute.useSearch());
    const navigate = calendarRoute.useNavigate();
    const handleSearchChange = useCallback(
      (next: CalendarSearch) => void navigate({ search: next, replace: true }),
      [navigate],
    );
    return <CalendarPage search={search} onSearchChange={handleSearchChange} />;
  },
});

const newsSearchSchema = z.object({
  region: newsRegionSchema.optional().catch(undefined),
  source: z.string().min(1).optional().catch(undefined),
  symbol: z.string().min(1).optional().catch(undefined),
  watchlist: z.boolean().optional().catch(undefined),
});

const newsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/news",
  validateSearch: newsSearchSchema,
  component: function NewsRoute() {
    const search = newsRoute.useSearch();
    const navigate = newsRoute.useNavigate();
    const handleSearchChange = useCallback(
      (next: z.infer<typeof newsSearchSchema>) => void navigate({ search: next, replace: true }),
      [navigate],
    );
    return <NewsPage search={search} onSearchChange={handleSearchChange} />;
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  newsRoute,
  blogRoute,
  blogPostRoute,
  authorRoute,
  myPostsRoute,
  marketRoute,
  marketVnRoute,
  marketUsRoute,
  marketJpRoute,
  marketEuIndexRoute,
  marketEuRoute,
  dashboardRoute,
  boardRoute,
  screenerRoute,
  backtestRoute,
  backtestResultRoute,
  seasonsRoute,
  seasonDetailRoute,
  leaderboardRoute,
  calendarRoute,
  adminSeasonsRoute,
  adminNewsRoute,
  adminBlogRoute,
  symbolRoute,
  tradeRoute,
  journalRoute,
  alertsRoute,
  notificationsRoute,
  loginRoute,
  registerRoute,
  verifyEmailRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  accountRoute,
  termsRoute,
  learnRoute,
]);

export function createAppRouter(options: { history?: RouterHistory } = {}) {
  return createRouter({ routeTree, history: options.history, defaultNotFoundComponent: NotFoundPage });
}

export const router = createAppRouter();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
