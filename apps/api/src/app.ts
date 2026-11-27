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

import { registerOriginGuard } from "./auth/origin-guard.js";
import { authRoutes } from "./auth/routes.js";
import { registerSessionResolver } from "./auth/session.js";
import type { TrustProxySetting } from "./config.js";
import type { Mailer } from "./mail/mailer.js";
import { marketRoutes } from "./market/routes.js";
import { notFoundProblem, PROBLEM_CONTENT_TYPE, toProblem } from "./problem.js";
import { watchlistRoutes } from "./watchlist/routes.js";
import { registerGateway, type GatewayOptions } from "./ws/gateway.js";

export const API_PREFIX = "/api/v1";

const SERVER_ERROR_STATUS = 500;
// 200 channels × ~40 chars ≈ 9 KiB is the largest legitimate command; ws closes larger frames with 1009.
const WS_MAX_PAYLOAD_BYTES = 16_384;

export interface AppDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly subscriber?: Redis;
  readonly mailer: Mailer;
  readonly clock: () => Date;
  /** The web app's origin: CSRF guard reference and base of mailed links. */
  readonly appOrigin: string;
  readonly wsOptions?: GatewayOptions;
}

export interface AppOptions {
  readonly logger?: boolean;
  /** Adds `Secure` to the session cookie; true in production. */
  readonly secureCookies?: boolean;
  /** Fastify `trustProxy` (env TRUST_PROXY); also enables `CF-Connecting-IP` for the WS per-IP limit. */
  readonly trustProxy?: TrustProxySetting;
  /** WS_ALLOW_MISSING_ORIGIN; default false (every upgrade must send APP_ORIGIN). */
  readonly wsAllowMissingOrigin?: boolean;
}

interface RealtimeSettings {
  readonly trustProxy: TrustProxySetting;
  readonly allowMissingOrigin: boolean;
}

function registerRealtime(app: FastifyInstance, deps: AppDeps, settings: RealtimeSettings): void {
  const subscriber =
    deps.subscriber ??
    (typeof deps.redis.duplicate === "function" ? deps.redis.duplicate() : ({} as Redis));
  const ownsSubscriber = deps.subscriber === undefined && typeof subscriber.disconnect === "function";
  if (ownsSubscriber) {
    app.addHook("onClose", async () => {
      subscriber.disconnect();
    });
  }
  app.register(async (wsApp) => {
    await registerGateway(wsApp, {
      db: deps.db,
      redis: deps.redis,
      subscriber,
      clock: deps.clock,
      appOrigin: deps.appOrigin,
      trustProxy: settings.trustProxy,
      allowMissingOrigin: settings.allowMissingOrigin,
      options: deps.wsOptions,
    });
  });
}

export function buildApp(deps: AppDeps, options: AppOptions = {}): FastifyInstance {
  const trustProxy = options.trustProxy ?? false;
  const app = Fastify({ logger: options.logger ?? false, trustProxy });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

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
  app.register(fastifyCookie);
  app.register(fastifyWebsocket, { options: { perMessageDeflate: false, maxPayload: WS_MAX_PAYLOAD_BYTES } });
  registerOriginGuard(app, deps.appOrigin);
  registerSessionResolver(app, { db: deps.db, clock: deps.clock, secure });
  registerRealtime(app, deps, { trustProxy, allowMissingOrigin: options.wsAllowMissingOrigin ?? false });

  app.register(fastifySwagger, {
    openapi: {
      info: { title: "GemTrade API", version: "1.0.0" },
    },
    transform: jsonSchemaTransform,
  });

  app.register(marketRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(watchlistRoutes, { prefix: API_PREFIX, db: deps.db, redis: deps.redis, clock: deps.clock });
  app.register(authRoutes, { prefix: `${API_PREFIX}/auth`, ...deps, secure });

  app.get(`${API_PREFIX}/openapi.json`, { schema: { hide: true } }, async () => app.swagger());

  return app;
}
