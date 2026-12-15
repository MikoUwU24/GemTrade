// Note (review M11): `continuous_futures_on` ranks all VN30 contracts globally; this suite uses
// 2031-01-16/17 dates so its S6FA contracts stay isolated from dev/other test contracts.
import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  ensurePersonalAccounts,
  seedTestFuturesPosition,
} from "@gemtrade/trading-store";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-alias-s6.example";
const PREFIX = "S6FA";
const CONTRACT_A = `${PREFIX}1`;
const CONTRACT_B = `${PREFIX}2`;
const DAY_1 = "2031-01-16";
const DAY_2 = "2031-01-17";
const DAY_1_MS = Date.parse("2031-01-16T03:05:30.000Z");
const DAY_2_MS = Date.parse("2031-01-17T03:05:30.000Z");
const DAY_NONE_MS = Date.parse("2031-03-03T03:05:30.000Z");
const HTTP = { ok: 200, created: 201, conflict: 409, unprocessable: 422 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clockMs = DAY_1_MS;

async function call(
  method: InjectOptions["method"],
  path: string,
  options: { readonly body?: object; readonly cookie?: string } = {},
) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUserCookie(name: string): Promise<{ userId: string; cookie: string }> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({
      user_id: userId,
      token_hash: hashToken(token),
      last_seen_at: new Date(DAY_1_MS),
      created_at: new Date(DAY_1_MS),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

beforeAll(async () => {
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date(DAY_1_MS),
    marketClock: () => new Date(clockMs),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: CONTRACT_A, lastTradingDate: DAY_1 });
  await createTestFutureContract(db, { symbol: CONTRACT_B, lastTradingDate: "2031-02-20" });
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: CONTRACT_A, trading_date: DAY_1, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
      { symbol: CONTRACT_B, trading_date: DAY_1, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
      { symbol: CONTRACT_A, trading_date: DAY_2, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
      { symbol: CONTRACT_B, trading_date: DAY_2, ref: 13_000, ceil: 13_910, floor: 12_090, source: "dnse" },
    ])
    .execute();
});

beforeEach(async () => {
  clockMs = DAY_1_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.hset("sys:state", "phase:DERIVATIVES", JSON.stringify({ phase: "CONT", ts: DAY_1_MS }));
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await app.close();
  await redis.quit();
  await closeDb(db);
});

describe("API futures alias resolution (Ruling 12)", () => {
  it("order on VN30F1M stores real contract, echoes alias, retries 200 same day and 409 across roll", async () => {
    const { userId, cookie } = await createUserCookie("al1");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: new Date(clockMs) });
    const body = { clientOrderId: "a1", symbol: "VN30F1M", side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 };

    const response = await call("POST", `/accounts/${derivatives.id}/orders`, { cookie, body });
    expect(response.statusCode).toBe(HTTP.created);
    expect(response.json()).toMatchObject({ symbol: CONTRACT_A, requestedSymbol: "VN30F1M" });

    const row = await db.selectFrom("orders").select(["symbol", "requested_symbol", "request_fingerprint"]).where("id", "=", (response.json() as { id: string }).id).executeTakeFirstOrThrow();
    expect(row).toEqual({ symbol: CONTRACT_A, requested_symbol: "VN30F1M", request_fingerprint: `${CONTRACT_A}|buy|LO|1|13000` });

    const retrySameDay = await call("POST", `/accounts/${derivatives.id}/orders`, { cookie, body });
    expect(retrySameDay.statusCode).toBe(HTTP.ok);
    expect(retrySameDay.json()).toMatchObject({ id: (response.json() as { id: string }).id });

    clockMs = DAY_2_MS;
    const retryAfterRoll = await call("POST", `/accounts/${derivatives.id}/orders`, { cookie, body });
    expect(retryAfterRoll.statusCode).toBe(HTTP.conflict);
    expect(retryAfterRoll.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });

    const retryRealCode = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { ...body, symbol: CONTRACT_A },
    });
    expect(retryRealCode.statusCode).toBe(HTTP.ok);
  });

  it("VN30F2M resolves to next contract; after roll VN30F1M resolves to CONTRACT_B", async () => {
    const { userId, cookie } = await createUserCookie("al2");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: new Date(clockMs) });
    const frontTwoResponse = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "a2", symbol: "VN30F2M", side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 },
    });
    expect(frontTwoResponse.statusCode).toBe(HTTP.created);
    expect(frontTwoResponse.json()).toMatchObject({ symbol: CONTRACT_B, requestedSymbol: "VN30F2M" });

    clockMs = DAY_2_MS;
    const frontOneResponse = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "a3", symbol: "VN30F1M", side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 },
    });
    expect(frontOneResponse.statusCode).toBe(HTTP.created);
    expect(frontOneResponse.json()).toMatchObject({ symbol: CONTRACT_B, requestedSymbol: "VN30F1M" });
  });
});

describe("API futures conditional alias resolution (FR1, FR3)", () => {
  it("conditional order on VN30F1M stores real contract, retries 200 same day, and rejects 409 across roll", async () => {
    const { userId, cookie } = await createUserCookie("al-cond");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: new Date(clockMs) });
    await seedTestFuturesPosition(db, {
      accountId: derivatives.id,
      symbol: CONTRACT_A,
      side: "buy",
      quantity: 1,
      price: 13_000,
      tradingDate: DAY_1,
      occurredAt: new Date(clockMs),
    });
    const body = {
      clientRequestId: "cond-alias-1",
      symbol: "VN30F1M",
      quantity: 1,
      stopLoss: { triggerPrice: 12_800, orderType: "MKT" },
    };

    const created = await call("POST", `/accounts/${derivatives.id}/conditional-orders`, { cookie, body });
    expect(created.statusCode).toBe(HTTP.created);
    expect(created.json()).toMatchObject({
      conditionalOrders: [
        expect.objectContaining({ symbol: CONTRACT_A, side: "sell", kind: "stop_loss", quantity: 1, expiresOn: DAY_1 }),
      ],
    });

    const replaySameDay = await call("POST", `/accounts/${derivatives.id}/conditional-orders`, { cookie, body });
    expect(replaySameDay.statusCode).toBe(HTTP.ok);
    expect(replaySameDay.json()).toEqual(created.json());

    clockMs = DAY_2_MS;
    const replayAfterRoll = await call("POST", `/accounts/${derivatives.id}/conditional-orders`, { cookie, body });
    expect(replayAfterRoll.statusCode).toBe(HTTP.conflict);
    expect(replayAfterRoll.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });
  });
});

describe("API futures alias unresolved & trading-info", () => {

  it("unresolved alias (2031-03-03): new key -> 422 ORDER_CONTRACT_UNRESOLVED; existing key -> 409", async () => {
    const { userId, cookie } = await createUserCookie("al3");
    const { derivatives } = await ensurePersonalAccounts(db, { userId, now: new Date(clockMs) });
    await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "existing-key", symbol: "VN30F1M", side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 },
    });

    clockMs = DAY_NONE_MS;
    const unresolvedNew = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "new-key", symbol: "VN30F1M", side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 },
    });
    expect(unresolvedNew.statusCode).toBe(HTTP.unprocessable);
    expect(unresolvedNew.json()).toMatchObject({ code: "ORDER_CONTRACT_UNRESOLVED" });

    const unresolvedExisting = await call("POST", `/accounts/${derivatives.id}/orders`, {
      cookie,
      body: { clientOrderId: "existing-key", symbol: "VN30F1M", side: "buy", type: "LO", quantity: 1, limitPrice: 13_000 },
    });
    expect(unresolvedExisting.statusCode).toBe(HTTP.conflict);
  });

  it("trading-info for VN30F1M returns contractSymbol CONTRACT_A and futures params", async () => {
    const response = await call("GET", "/instruments/VN30F1M/trading-info");
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json()).toMatchObject({
      symbol: "VN30F1M",
      contractSymbol: CONTRACT_A,
      futures: { vndPerPriceUnit: 10_000 },
    });
  });
});
