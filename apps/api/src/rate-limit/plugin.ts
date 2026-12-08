import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";

import type { ClientIpResolver } from "../client-ip.js";
import { PROBLEM_CONTENT_TYPE, ProblemError, toProblem } from "../problem.js";
import { takeToken } from "./token-bucket.js";

const API_PREFIX = "/api/v1";
const SECONDS_PER_MINUTE = 60;
const HTTP_TOO_MANY_REQUESTS = 429;

const SCREENER_CAPACITY = 30;
const ORDERS_CAPACITY = 10;
const LOGIN_CAPACITY = 10;
const AUTH_CAPACITY = 5;
const DEFAULT_CAPACITY = 300;

interface RateLimitTier {
  readonly name: string;
  readonly capacity: number;
  readonly refillPerSecond: number;
  readonly keyBy: "userOrIp" | "ip";
}

const SCREENER_TIER: RateLimitTier = {
  name: "screener",
  capacity: SCREENER_CAPACITY,
  refillPerSecond: SCREENER_CAPACITY / SECONDS_PER_MINUTE,
  keyBy: "userOrIp",
};

const ORDERS_TIER: RateLimitTier = {
  name: "orders",
  capacity: ORDERS_CAPACITY,
  refillPerSecond: ORDERS_CAPACITY,
  keyBy: "userOrIp",
};

const LOGIN_TIER: RateLimitTier = {
  name: "login",
  capacity: LOGIN_CAPACITY,
  refillPerSecond: LOGIN_CAPACITY / SECONDS_PER_MINUTE,
  keyBy: "ip",
};

const AUTH_TIER: RateLimitTier = {
  name: "auth",
  capacity: AUTH_CAPACITY,
  refillPerSecond: AUTH_CAPACITY / SECONDS_PER_MINUTE,
  keyBy: "ip",
};

const DEFAULT_TIER: RateLimitTier = {
  name: "default",
  capacity: DEFAULT_CAPACITY,
  refillPerSecond: DEFAULT_CAPACITY / SECONDS_PER_MINUTE,
  keyBy: "ip",
};

const ROUTE_TIERS: ReadonlyMap<string, RateLimitTier> = new Map([
  [`POST ${API_PREFIX}/screener/run`, SCREENER_TIER],
  [`POST ${API_PREFIX}/screener/export.csv`, SCREENER_TIER],
  [`POST ${API_PREFIX}/accounts/:accountId/orders`, ORDERS_TIER],
  [`POST ${API_PREFIX}/auth/login`, LOGIN_TIER],
  [`POST ${API_PREFIX}/auth/register`, AUTH_TIER],
  [`POST ${API_PREFIX}/auth/forgot-password`, AUTH_TIER],
  [`POST ${API_PREFIX}/auth/resend-verification`, AUTH_TIER],
]);

export interface RateLimitPluginDeps {
  readonly redis: Redis;
  readonly clock: () => Date;
  readonly clientIp: ClientIpResolver;
  readonly enabled?: boolean;
}

function resolveRateLimitTier(method: string, routeUrl: string | undefined): RateLimitTier {
  if (routeUrl === undefined) return DEFAULT_TIER;
  return ROUTE_TIERS.get(`${method.toUpperCase()} ${routeUrl}`) ?? DEFAULT_TIER;
}

function buildRateLimitKey(input: {
  readonly tier: RateLimitTier;
  readonly request: FastifyRequest;
  readonly clientIp: ClientIpResolver;
}): string {
  const subject =
    input.tier.keyBy === "userOrIp" && input.request.auth !== null
      ? `user:${input.request.auth.userId}`
      : `ip:${input.clientIp(input.request)}`;
  return `rl:${input.tier.name}:${subject}`;
}

/**
 * Enforces tiered Valkey token-bucket limits on every HTTP request.
 * Must be registered after `registerSessionResolver` so `request.auth` is populated.
 */
export function registerRateLimit(app: FastifyInstance, deps: RateLimitPluginDeps): void {
  if (deps.enabled === false) return;
  app.addHook("onRequest", async (request, reply) => {
    const tier = resolveRateLimitTier(request.method, request.routeOptions.url);
    const key = buildRateLimitKey({ tier, request, clientIp: deps.clientIp });
    const result = await takeToken(deps.redis, {
      key,
      capacity: tier.capacity,
      refillPerSecond: tier.refillPerSecond,
      now: deps.clock().getTime(),
      log: request.log,
    });
    if (result.allowed) return;
    const problem = toProblem(
      new ProblemError(
        HTTP_TOO_MANY_REQUESTS,
        "RATE_LIMITED",
        `Rate limit exceeded; retry in ${String(result.retryAfterSeconds)} seconds.`,
      ),
    );
    return reply
      .code(HTTP_TOO_MANY_REQUESTS)
      .header("Retry-After", String(result.retryAfterSeconds))
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem);
  });
}
