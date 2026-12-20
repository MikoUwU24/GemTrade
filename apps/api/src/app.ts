import fastifyCookie from "@fastify/cookie";
import fastifySwagger from "@fastify/swagger";
import fastifyWebsocket from "@fastify/websocket";
import type { DB } from "@gemtrade/db";
import Fastify, { type FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import { alertRoutes } from "./alerts/routes.js";
import { registerOriginGuard } from "./auth/origin-guard.js";
import { authRoutes } from "./auth/routes.js";
import { registerSessionResolver } from "./auth/session.js";
import { backtestRoutes } from "./backtest/routes.js";
import { createClientIpResolver, type ClientIpResolver } from "./client-ip.js";
import type { TrustProxySetting } from "./client-ip.js";
import type { Mailer } from "@gemtrade/mailer";
import { dashboardRoutes } from "./dashboard/routes.js";
import { leaderboardRoutes } from "./leaderboard/routes.js";
import { marketPageRoutes } from "./market/market-page-routes.js";
import { marketOverviewRoutes } from "./market/overview-routes.js";
import { marketRoutes } from "./market/routes.js";
import { createApiMetrics, type ApiMetrics, type WsMetricsHooks } from "./metrics/registry.js";
import { notificationsRoutes } from "./notifications/routes.js";
import { performanceRoutes } from "./performance/routes.js";
import { notFoundProblem, PROBLEM_CONTENT_TYPE, toProblem } from "./problem.js";
import { registerRateLimit } from "./rate-limit/plugin.js";
import { screenerRoutes } from "./screener/routes.js";
import { adminSeasonRoutes } from "./seasons/admin-routes.js";
import { calendarRoutes } from "./calendar/routes.js";
import { adminBlogRoutes } from "./blog/admin-routes.js";
import { myBlogRoutes } from "./blog/community/my-routes.js";
import { adminCommunityRoutes, communityRoutes } from "./blog/community/routes.js";
import { blogRoutes } from "./blog/routes.js";
import { fundamentalsRoutes } from "./fundamentals/routes.js";
import { foreignRoutes } from "./market/foreign-routes.js";
import { tradesRoutes } from "./market/trades-routes.js";
import { adminNewsRoutes } from "./news/admin-routes.js";
import { seoRoutes } from "./seo/routes.js";
import { newsRoutes } from "./news/routes.js";
import { seasonRoutes } from "./seasons/routes.js";
import { settingsRoutes } from "./settings/routes.js";
import { tradingRoutes } from "./trading/routes.js";
import { watchlistRoutes } from "./watchlist/routes.js";
import { chartLayoutRoutes } from "./chart-layouts/routes.js";
import { journalRoutes } from "./journal/routes.js";
import { registerGateway, type GatewayOptions } from "./ws/gateway.js";
import type { SubscriberConnection } from "./ws/market-subscriber.js";

export const API_PREFIX = "/api/v1";

const SERVER_ERROR_STATUS = 500;
const NS_PER_SECOND = 1_000_000_000;
const SECURITY_HEADERS = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["X-Frame-Options", "DENY"],
] as const;
// 200 channels × ~40 chars ≈ 9 KiB is the largest legitimate command; ws closes larger frames with 1009.
const WS_MAX_PAYLOAD_BYTES = 16_384;
// Safe test-only fallback when buildApp is invoked directly in non-notification test suites;
// server.ts always supplies loadConfig().notifyLinkSecret (required >= 32 chars).
const DEFAULT_TEST_NOTIFY_LINK_SECRET = "dev-test-only-notify-link-secret-32-bytes";

export interface AppDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  /** Optional dedicated fast-fail Valkey client for HTTP rate limiting; defaults to `redis`. */
  readonly rateLimitRedis?: Redis;
  /** Dedicated connection in subscriber mode for the WS gateway; the caller owns its lifecycle. */
  readonly subscriber: SubscriberConnection;
  readonly mailer: Mailer;
  readonly clock: () => Date;
  readonly marketClock?: () => Date;
  /** The web app's origin: CSRF guard reference and base of mailed links. */
  readonly appOrigin: string;
  /** HMAC secret for signing/verifying notification unsubscribe links (>= 32 chars). */
  readonly notifyLinkSecret?: string;
  /** Optional Telegram bot username (without leading @); when omitted, Telegram linking is disabled. */
  readonly telegramBotUsername?: string;
  /** Optional VAPID public key for Web Push; when omitted, Web Push subscription is disabled. */
  readonly vapidPublicKey?: string;
  /** Built web index.html for the SEO page route (BR-159); omitted disables the route. */
  readonly indexHtml?: string;
  readonly wsOptions?: GatewayOptions;
}

export interface AppOptions {
  readonly logger?: boolean;
  /** Adds `Secure` to the session cookie; true in production. */
  readonly secureCookies?: boolean;
  /** Fastify `trustProxy` (env TRUST_PROXY): proxy peers whose CF-Connecting-IP / X-Forwarded-For are believed. */
  readonly trustProxy?: TrustProxySetting;
  /** WS_ALLOW_MISSING_ORIGIN; default false (every upgrade must send APP_ORIGIN). */
  readonly wsAllowMissingOrigin?: boolean;
  /** Enables HTTP Valkey rate limiting; defaults to true. */
  readonly rateLimit?: { readonly enabled?: boolean };
  /** Isolated Prometheus metrics registry/collectors; defaults to a fresh registry per app. */
  readonly metrics?: ApiMetrics;
}

interface RealtimeSettings {
  readonly clientIp: ClientIpResolver;
  readonly allowMissingOrigin: boolean;
  readonly wsMetrics: WsMetricsHooks;
}

function registerRealtime(app: FastifyInstance, deps: AppDeps, settings: RealtimeSettings): void {
  app.register(async (wsApp) => {
    await registerGateway(wsApp, {
      db: deps.db,
      redis: deps.redis,
      subscriber: deps.subscriber,
      clock: deps.clock,
      appOrigin: deps.appOrigin,
      clientIp: settings.clientIp,
      allowMissingOrigin: settings.allowMissingOrigin,
      options: deps.wsOptions,
      metrics: settings.wsMetrics,
    });
  });
}

function buildNotificationsOptions(deps: AppDeps) {
  return {
    prefix: API_PREFIX,
    db: deps.db,
    clock: deps.clock,
    notifyLinkSecret: deps.notifyLinkSecret ?? DEFAULT_TEST_NOTIFY_LINK_SECRET,
    ...(deps.telegramBotUsername === undefined ? {} : { telegramBotUsername: deps.telegramBotUsername }),
    ...(deps.vapidPublicKey === undefined ? {} : { vapidPublicKey: deps.vapidPublicKey }),
  };
}

function registerBlogRoutes(app: FastifyInstance, deps: Pick<AppDeps, "db" | "redis" | "clock">): void {
  app.register(adminBlogRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(blogRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(myBlogRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(communityRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(adminCommunityRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
}

function registerHttpRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  authSettings: { readonly secure: boolean; readonly clientIp: ClientIpResolver },
): void {
  app.register(marketRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(marketOverviewRoutes, {
    prefix: API_PREFIX,
    db: deps.db,
    redis: deps.redis,
    marketClock: deps.marketClock ?? deps.clock,
  });
  app.register(marketPageRoutes, {
    prefix: API_PREFIX,
    db: deps.db,
    redis: deps.redis,
    marketClock: deps.marketClock ?? deps.clock,
  });
  app.register(foreignRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(tradesRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(fundamentalsRoutes, { prefix: API_PREFIX, db: deps.db });
  app.register(screenerRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(backtestRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(performanceRoutes, { prefix: API_PREFIX, db: deps.db });
  app.register(dashboardRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(settingsRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(leaderboardRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(alertRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(notificationsRoutes, buildNotificationsOptions(deps));
  app.register(watchlistRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(chartLayoutRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(journalRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(seasonRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(calendarRoutes, { prefix: API_PREFIX, db: deps.db });
  app.register(newsRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(adminNewsRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  registerBlogRoutes(app, deps);
  app.register(seoRoutes, { prefix: API_PREFIX, db: deps.db, indexHtml: deps.indexHtml ?? null, appOrigin: deps.appOrigin, clock: deps.clock });
  app.register(adminSeasonRoutes, { prefix: API_PREFIX, db: deps.db, clock: deps.clock });
  app.register(tradingRoutes, {
    prefix: API_PREFIX,
    db: deps.db,
    redis: deps.redis,
    marketClock: deps.marketClock ?? deps.clock,
    clock: deps.clock,
  });
  app.register(authRoutes, { prefix: `${API_PREFIX}/auth`, ...deps, ...authSettings });
  app.get(`${API_PREFIX}/openapi.json`, { schema: { hide: true } }, async () => app.swagger());
}

function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (_request, reply, payload) => {
    for (const [name, value] of SECURITY_HEADERS) {
      reply.header(name, value);
    }
    return payload;
  });
}

function registerHttpMetrics(app: FastifyInstance, metrics: ApiMetrics): void {
  const startTimes = new WeakMap<object, bigint>();
  app.addHook("onRequest", async (request) => {
    startTimes.set(request, process.hrtime.bigint());
  });
  app.addHook("onResponse", async (request, reply) => {
    const startNs = startTimes.get(request);
    if (startNs === undefined) return;
    const durationSeconds = Number(process.hrtime.bigint() - startNs) / NS_PER_SECOND;
    const route = request.routeOptions.url ?? "unmatched";
    metrics.httpRequestDurationSeconds.observe(
      { method: request.method, route, status: String(reply.statusCode) },
      durationSeconds,
    );
  });
}

export function buildApp(deps: AppDeps, options: AppOptions = {}): FastifyInstance {
  const trustProxy = options.trustProxy ?? false;
  const metrics = options.metrics ?? createApiMetrics();
  const app = Fastify({ logger: options.logger ?? false, trustProxy });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerHttpMetrics(app, metrics);
  registerSecurityHeaders(app);

  app.setErrorHandler(async (error, request, reply) => {
    const problem = toProblem(error);
    if (problem.status >= SERVER_ERROR_STATUS) request.log.error({ err: error }, "unhandled error");
    return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });

  app.setNotFoundHandler(async (request, reply) => {
    const problem = notFoundProblem(request.method, request.url);
    return reply.code(problem.status).type(PROBLEM_CONTENT_TYPE).send(problem);
  });

  const secure = options.secureCookies ?? false;
  const clientIp = createClientIpResolver(trustProxy);
  const rateLimitBase = {
    redis: deps.rateLimitRedis ?? deps.redis,
    clock: deps.clock,
    clientIp,
    ...(options.rateLimit?.enabled === undefined ? {} : { enabled: options.rateLimit.enabled }),
  };
  app.register(fastifyCookie);
  app.register(fastifyWebsocket, { options: { perMessageDeflate: false, maxPayload: WS_MAX_PAYLOAD_BYTES } });
  registerOriginGuard(app, deps.appOrigin);
  registerRateLimit(app, { ...rateLimitBase, phase: "ip" });
  registerSessionResolver(app, { db: deps.db, clock: deps.clock, secure });
  registerRateLimit(app, { ...rateLimitBase, phase: "userOrIp" });
  registerRealtime(app, deps, {
    clientIp,
    allowMissingOrigin: options.wsAllowMissingOrigin ?? false,
    wsMetrics: metrics.ws,
  });

  app.register(fastifySwagger, {
    openapi: {
      info: { title: "GemTrade API", version: "1.0.0" },
    },
    transform: jsonSchemaTransform,
  });

  registerHttpRoutes(app, deps, { secure, clientIp });

  return app;
}
