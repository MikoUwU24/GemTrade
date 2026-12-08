import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClientIpResolver, type TrustProxySetting } from "../client-ip.js";
import { PROBLEM_CONTENT_TYPE } from "../problem.js";
import { registerRateLimit } from "./plugin.js";

const APP_PREFIX = "/api/v1";
const BASE_TIME_MS = 1_900_000_000_000;
const MS_PER_SECOND = 1000;
const KEY_ARG_INDEX = 2;
const CAP_ARG_INDEX = 3;
const REFILL_ARG_INDEX = 4;
const NOW_ARG_INDEX = 5;
const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const SCREENER_CAPACITY = 30;
const ORDERS_CAPACITY = 10;
const LOGIN_CAPACITY = 10;
const AUTH_CAPACITY = 5;
const DEFAULT_CAPACITY = 300;
const TRUSTED_PROXY_IP = "10.0.0.10";
const CLIENT_IP_A = "203.0.113.10";
const CLIENT_IP_B = "203.0.113.20";
const USER_ID_A = "user-alpha";

interface BucketState {
  tokens: number;
  lastMs: number;
}

function createInMemoryEvalRedis(options: { readonly failEval?: boolean } = {}): {
  readonly redis: Redis;
  readonly keys: string[];
} {
  const buckets = new Map<string, BucketState>();
  const keys: string[] = [];
  const evalScript = vi.fn(async (...args: unknown[]) => {
    if (options.failEval === true) throw new Error("Simulated Valkey failure");
    const key = String(args[KEY_ARG_INDEX]);
    keys.push(key);
    const capacity = Number(args[CAP_ARG_INDEX]);
    const refillPerSecond = Number(args[REFILL_ARG_INDEX]);
    const nowMs = Number(args[NOW_ARG_INDEX]);
    const current = buckets.get(key) ?? { tokens: capacity, lastMs: nowMs };
    const elapsedMs = Math.max(0, nowMs - current.lastMs);
    let tokens = Math.min(capacity, current.tokens + (elapsedMs / MS_PER_SECOND) * refillPerSecond);
    let allowed = 0;
    let retryAfterSeconds = 0;
    if (tokens >= 1) {
      tokens -= 1;
      allowed = 1;
    } else {
      retryAfterSeconds = Math.max(1, Math.ceil((1 - tokens) / refillPerSecond));
    }
    buckets.set(key, { tokens, lastMs: nowMs });
    return [allowed, retryAfterSeconds];
  });
  return { redis: { eval: evalScript } as unknown as Redis, keys };
}

function createPluginTestApp(options: {
  readonly redis: Redis;
  readonly trustProxy?: TrustProxySetting;
  readonly enabled?: boolean;
  readonly authHeaderUserId?: boolean;
}): { readonly app: FastifyInstance; readonly warnSpy: ReturnType<typeof vi.fn> } {
  const trustProxy = options.trustProxy ?? false;
  const app = Fastify({ logger: false, trustProxy });
  const warnSpy = vi.fn();
  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (request) => {
    vi.spyOn(request.log, "warn").mockImplementation(warnSpy);
    if (options.authHeaderUserId !== false && typeof request.headers["x-test-user"] === "string") {
      Object.assign(request, {
        auth: {
          userId: request.headers["x-test-user"],
          sessionId: "sess-1",
          emailVerified: true,
          role: "user",
        },
      });
    }
  });
  registerRateLimit(app, {
    redis: options.redis,
    clock: () => new Date(BASE_TIME_MS),
    clientIp: createClientIpResolver(trustProxy),
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
  });
  app.post(`${APP_PREFIX}/screener/run`, async () => ({ ok: true }));
  app.post(`${APP_PREFIX}/screener/export.csv`, async () => "csv");
  app.post(`${APP_PREFIX}/accounts/:accountId/orders`, async () => ({ ok: true }));
  app.post(`${APP_PREFIX}/auth/login`, async () => ({ ok: true }));
  app.post(`${APP_PREFIX}/auth/register`, async () => ({ ok: true }));
  app.post(`${APP_PREFIX}/auth/forgot-password`, async () => ({ ok: true }));
  app.post(`${APP_PREFIX}/auth/resend-verification`, async () => ({ ok: true }));
  app.get(`${APP_PREFIX}/instruments`, async () => ({ ok: true }));
  return { app, warnSpy };
}

async function expectTierCap(params: {
  readonly app: FastifyInstance;
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly capacity: number;
  readonly headers?: Record<string, string>;
}): Promise<void> {
  for (let index = 0; index < params.capacity; index += 1) {
    const response = await params.app.inject({
      method: params.method,
      url: params.url,
      remoteAddress: CLIENT_IP_A,
      ...(params.headers === undefined ? {} : { headers: params.headers }),
    });
    expect(response.statusCode).toBe(HTTP_OK);
  }
  const rejected = await params.app.inject({
    method: params.method,
    url: params.url,
    remoteAddress: CLIENT_IP_A,
    ...(params.headers === undefined ? {} : { headers: params.headers }),
  });
  expect(rejected.statusCode).toBe(HTTP_TOO_MANY);
  expect(rejected.headers["content-type"]).toContain(PROBLEM_CONTENT_TYPE);
  expect(rejected.json()).toMatchObject({
    type: "about:blank",
    title: "Too Many Requests",
    status: HTTP_TOO_MANY,
    code: "RATE_LIMITED",
  });
  const retryAfter = Number(rejected.headers["retry-after"]);
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThanOrEqual(1);
}

const appsToClose: FastifyInstance[] = [];

afterEach(async () => {
  while (appsToClose.length > 0) {
    const instance = appsToClose.pop();
    if (instance !== undefined) await instance.close();
  }
});

describe("registerRateLimit screener & orders tiers", () => {
  it("enforces 30/min on screener run keyed by user when authenticated", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis });
    appsToClose.push(app);
    await expectTierCap({
      app,
      method: "POST",
      url: `${APP_PREFIX}/screener/run`,
      capacity: SCREENER_CAPACITY,
      headers: { "x-test-user": USER_ID_A },
    });
    expect(keys[0]).toContain(`user:${USER_ID_A}`);
  });

  it("enforces 30/min on screener export keyed by ip when unauthenticated", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis });
    appsToClose.push(app);
    await expectTierCap({
      app,
      method: "POST",
      url: `${APP_PREFIX}/screener/export.csv`,
      capacity: SCREENER_CAPACITY,
    });
    expect(keys[0]).toContain(`ip:${CLIENT_IP_A}`);
  });

  it("enforces 10/s on POST /api/v1/accounts/:accountId/orders", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis });
    appsToClose.push(app);
    await expectTierCap({
      app,
      method: "POST",
      url: `${APP_PREFIX}/accounts/acc-1/orders`,
      capacity: ORDERS_CAPACITY,
      headers: { "x-test-user": USER_ID_A },
    });
    expect(keys[0]).toContain(`user:${USER_ID_A}`);
  });
});

describe("registerRateLimit auth & default tiers", () => {
  it("enforces 10/min strictly by IP on POST /auth/login in its own tier (E1)", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis });
    appsToClose.push(app);
    await expectTierCap({
      app,
      method: "POST",
      url: `${APP_PREFIX}/auth/login`,
      capacity: LOGIN_CAPACITY,
      headers: { "x-test-user": USER_ID_A },
    });
    expect(keys[0]).toBe(`rl:login:ip:${CLIENT_IP_A}`);
  });

  it("enforces 5/min strictly by IP on auth register, forgot-password, and resend-verification", async () => {
    for (const path of ["/auth/register", "/auth/forgot-password", "/auth/resend-verification"]) {
      const { redis, keys } = createInMemoryEvalRedis();
      const { app } = createPluginTestApp({ redis });
      appsToClose.push(app);
      await expectTierCap({
        app,
        method: "POST",
        url: `${APP_PREFIX}${path}`,
        capacity: AUTH_CAPACITY,
        headers: { "x-test-user": USER_ID_A },
      });
      expect(keys[0]).toContain(`ip:${CLIENT_IP_A}`);
      expect(keys[0]).not.toContain("user:");
    }
  });

  it("enforces 300/min strictly by IP on all other routes", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis });
    appsToClose.push(app);
    await expectTierCap({
      app,
      method: "GET",
      url: `${APP_PREFIX}/instruments`,
      capacity: DEFAULT_CAPACITY,
      headers: { "x-test-user": USER_ID_A },
    });
    expect(keys[0]).toContain(`ip:${CLIENT_IP_A}`);
    expect(keys[0]).not.toContain("user:");
  });
});

describe("registerRateLimit proxy IP, fail-open, and disable flag", () => {
  it("uses CF-Connecting-IP only when peer is a trusted proxy", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis, trustProxy: TRUSTED_PROXY_IP });
    appsToClose.push(app);

    await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: TRUSTED_PROXY_IP,
      headers: { "cf-connecting-ip": CLIENT_IP_B },
    });
    await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: CLIENT_IP_A,
      headers: { "cf-connecting-ip": CLIENT_IP_B },
    });

    expect(keys[0]).toContain(`ip:${CLIENT_IP_B}`);
    expect(keys[1]).toContain(`ip:${CLIENT_IP_A}`);
  });

  it("fails open and logs warning when Valkey eval rejects", async () => {
    const { redis } = createInMemoryEvalRedis({ failEval: true });
    const { app, warnSpy } = createPluginTestApp({ redis });
    appsToClose.push(app);

    const response = await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: CLIENT_IP_A,
    });

    expect(response.statusCode).toBe(HTTP_OK);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("bypasses rate limiting when enabled is false", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis, enabled: false });
    appsToClose.push(app);

    for (let index = 0; index < AUTH_CAPACITY + 1; index += 1) {
      const response = await app.inject({
        method: "POST",
        url: `${APP_PREFIX}/auth/register`,
        remoteAddress: CLIENT_IP_A,
      });
      expect(response.statusCode).toBe(HTTP_OK);
    }
    expect(keys).toHaveLength(0);
  });
});

describe("registerRateLimit IP validation and IPv6 /64 grouping (E5, E6)", () => {
  it("ignores invalid CF-Connecting-IP values and falls back to socket/XFF IP (E6)", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis, trustProxy: TRUSTED_PROXY_IP });
    appsToClose.push(app);

    await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: TRUSTED_PROXY_IP,
      headers: { "cf-connecting-ip": "not-an-ip, 198.51.100.1" },
    });

    expect(keys[0]).toBe(`rl:auth:ip:${TRUSTED_PROXY_IP}`);
  });

  it("groups IPv6 clients by /64 prefix and unwraps IPv4-mapped IPv6 addresses (E5)", async () => {
    const { redis, keys } = createInMemoryEvalRedis();
    const { app } = createPluginTestApp({ redis, trustProxy: TRUSTED_PROXY_IP });
    appsToClose.push(app);

    for (const host of ["1", "2", "3", "4", "5"]) {
      const ok = await app.inject({
        method: "POST",
        url: `${APP_PREFIX}/auth/register`,
        remoteAddress: TRUSTED_PROXY_IP,
        headers: { "cf-connecting-ip": `2001:db8:abcd:0012::${host}` },
      });
      expect(ok.statusCode).toBe(HTTP_OK);
    }
    const blocked = await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: TRUSTED_PROXY_IP,
      headers: { "cf-connecting-ip": "2001:db8:abcd:12:ffff::99" },
    });
    expect(blocked.statusCode).toBe(HTTP_TOO_MANY);
    expect(keys[0]).toBe("rl:auth:ip:2001:db8:abcd:12::/64");

    const otherSubnet = await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: TRUSTED_PROXY_IP,
      headers: { "cf-connecting-ip": "2001:db8:abcd:13::1" },
    });
    expect(otherSubnet.statusCode).toBe(HTTP_OK);

    await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: TRUSTED_PROXY_IP,
      headers: { "cf-connecting-ip": `::ffff:${CLIENT_IP_A}` },
    });
    expect(keys.at(-1)).toBe(`rl:auth:ip:${CLIENT_IP_A}`);
  });
});

describe("registerRateLimit two-phase ordering before session lookup (E7)", () => {
  it("runs IP tiers before session lookup while userOrIp tiers run after", async () => {
    const { redis } = createInMemoryEvalRedis();
    const app = Fastify({ logger: false });
    appsToClose.push(app);
    const sessionLookupSpy = vi.fn();
    app.decorateRequest("auth", null);
    registerRateLimit(app, {
      redis,
      clock: () => new Date(BASE_TIME_MS),
      clientIp: createClientIpResolver(false),
      phase: "ip",
    });
    app.addHook("onRequest", async () => {
      sessionLookupSpy();
    });
    registerRateLimit(app, {
      redis,
      clock: () => new Date(BASE_TIME_MS),
      clientIp: createClientIpResolver(false),
      phase: "userOrIp",
    });
    app.post(`${APP_PREFIX}/auth/register`, async () => ({ ok: true }));

    for (let index = 0; index < AUTH_CAPACITY; index += 1) {
      expect(
        (await app.inject({ method: "POST", url: `${APP_PREFIX}/auth/register`, remoteAddress: CLIENT_IP_A }))
          .statusCode,
      ).toBe(HTTP_OK);
    }
    expect(sessionLookupSpy).toHaveBeenCalledTimes(AUTH_CAPACITY);

    const rejected = await app.inject({
      method: "POST",
      url: `${APP_PREFIX}/auth/register`,
      remoteAddress: CLIENT_IP_A,
    });
    expect(rejected.statusCode).toBe(HTTP_TOO_MANY);
    expect(sessionLookupSpy).toHaveBeenCalledTimes(AUTH_CAPACITY);
  });
});
