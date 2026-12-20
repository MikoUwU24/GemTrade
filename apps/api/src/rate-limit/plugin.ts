import { isIP } from "node:net";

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
const BLOG_WRITE_CAPACITY = 30;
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

const BLOG_WRITE_TIER: RateLimitTier = {
  name: "blog",
  capacity: BLOG_WRITE_CAPACITY,
  refillPerSecond: BLOG_WRITE_CAPACITY / SECONDS_PER_MINUTE,
  keyBy: "userOrIp",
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
  [`POST ${API_PREFIX}/admin/blog/images`, SCREENER_TIER],
  [`POST ${API_PREFIX}/me/blog/images`, BLOG_WRITE_TIER],
  [`POST ${API_PREFIX}/me/blog/posts`, BLOG_WRITE_TIER],
  [`PATCH ${API_PREFIX}/me/blog/posts/:id`, BLOG_WRITE_TIER],
  [`PUT ${API_PREFIX}/blog/posts/:slug/like`, BLOG_WRITE_TIER],
  [`DELETE ${API_PREFIX}/blog/posts/:slug/like`, BLOG_WRITE_TIER],
  [`POST ${API_PREFIX}/blog/posts/:slug/comments`, BLOG_WRITE_TIER],
  [`PATCH ${API_PREFIX}/blog/comments/:id`, BLOG_WRITE_TIER],
  [`POST ${API_PREFIX}/blog/reports`, BLOG_WRITE_TIER],
  [`POST ${API_PREFIX}/accounts/:accountId/orders`, ORDERS_TIER],
  [`POST ${API_PREFIX}/accounts/:accountId/conditional-orders`, ORDERS_TIER],
  [`POST ${API_PREFIX}/auth/login`, LOGIN_TIER],
  [`POST ${API_PREFIX}/auth/register`, AUTH_TIER],
  [`POST ${API_PREFIX}/auth/forgot-password`, AUTH_TIER],
  [`POST ${API_PREFIX}/auth/resend-verification`, AUTH_TIER],
]);

type RateLimitPhase = "ip" | "userOrIp" | "all";

export interface RateLimitPluginDeps {
  readonly redis: Redis;
  readonly clock: () => Date;
  readonly clientIp: ClientIpResolver;
  readonly enabled?: boolean;
  /** Which tiers this hook enforces; split `"ip"` before session lookup and `"userOrIp"` after (E7). */
  readonly phase?: RateLimitPhase;
}

const IPV4_MAPPED_PREFIX = "::ffff:";
const IPV6_HEXTETS = 8;
const IPV6_PREFIX_GROUPS = 4;
const IPV6_FAMILY = 6;
const IPV4_FAMILY = 4;
const HEX_RADIX = 16;

function expandIpv6Hextets(address: string): string[] | null {
  const [leftPart = "", rightPart] = address.split("::");
  const left = leftPart === "" ? [] : leftPart.split(":");
  const right = rightPart === undefined || rightPart === "" ? [] : rightPart.split(":");
  const missing = IPV6_HEXTETS - (left.length + right.length);
  if (missing < 0 || (rightPart === undefined && missing !== 0)) return null;
  const full = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  return full.map((group) => Number.parseInt(group, HEX_RADIX).toString(HEX_RADIX));
}

/** Normalizes client IPs for bucket keys: unwraps IPv4-mapped IPv6 and groups IPv6 by /64 subnet (E5). */
function normalizeRateLimitIp(rawIp: string): string {
  const stripped = rawIp.trim().split("%")[0]?.toLowerCase() ?? "";
  if (stripped.startsWith(IPV4_MAPPED_PREFIX)) {
    const mappedV4 = stripped.slice(IPV4_MAPPED_PREFIX.length);
    if (isIP(mappedV4) === IPV4_FAMILY) return mappedV4;
  }
  if (isIP(stripped) !== IPV6_FAMILY) return stripped;
  const hextets = expandIpv6Hextets(stripped);
  if (hextets === null) return stripped;
  return `${hextets.slice(0, IPV6_PREFIX_GROUPS).join(":")}::/64`;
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
      : `ip:${normalizeRateLimitIp(input.clientIp(input.request))}`;
  return `rl:${input.tier.name}:${subject}`;
}

/**
 * Enforces tiered Valkey token-bucket limits on HTTP requests.
 * Use `phase: "ip"` before `registerSessionResolver` and `phase: "userOrIp"` after so
 * IP-only floods are rejected before hitting Postgres for session lookups (E7).
 */
export function registerRateLimit(app: FastifyInstance, deps: RateLimitPluginDeps): void {
  if (deps.enabled === false) return;
  const phase = deps.phase ?? "all";
  app.addHook("onRequest", async (request, reply) => {
    const tier = resolveRateLimitTier(request.method, request.routeOptions.url);
    if (phase !== "all" && tier.keyBy !== phase) return;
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
