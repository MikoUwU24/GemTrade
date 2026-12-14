import { FX_SPREAD_BPS, INTERNATIONAL_INITIAL_CASH } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { applyFx, fxQuote } from "@gemtrade/trading-core";
import {
  createVerifiedTestUser,
  deleteTestUsers,
  fillFxOrderInTx,
  formatFxRate,
  lockAccount,
  lockAccountFxOrder,
  reconcileAccount,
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
const DOMAIN = "api-fx-s15.example";
const TEST_SOURCE = "test-s15-fx-api";
const OPEN_INTL_PATH = "/trading/accounts/international";
const FX_ORDERS_PATH = "/trading/fx-orders";
const BASE_TIME_MS = Date.parse("2030-05-06T14:07:00.000Z");
const FILL_TIME = new Date("2030-05-06T14:15:00.000Z");
const RATE_EURUSD = "1.10000000";
const EXCHANGE_USD_CENTS = 100_000;
const HUGE_USD_CENTS = 50_000_000;
const SMALL_EUR_CENTS = 1_000;
const MISSING_ORDER_ID = "00000000-0000-4000-8000-000000000099";
const HTTP = { ok: 200, created: 201, notFound: 404, conflict: 409, unprocessable: 422 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let wallNowMs = BASE_TIME_MS;
let marketNowMs = BASE_TIME_MS;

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
  const token = `tok-fx-${name}-${String(Date.now())}-${String(Math.random())}`;
  await db
    .insertInto("sessions")
    .values({
      user_id: userId,
      token_hash: hashToken(token),
      last_seen_at: new Date(wallNowMs),
      created_at: new Date(wallNowMs),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId, cookie: `gt_session=${token}` };
}

async function openInternationalForUser(cookie: string): Promise<string> {
  const response = await call("POST", OPEN_INTL_PATH, { cookie });
  expect(response.statusCode).toBe(HTTP.created);
  return (response.json() as { account: { id: string } }).account.id;
}

async function cleanupTestData(): Promise<void> {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("fx_rates").where("source", "=", TEST_SOURCE).execute();
}

async function fillOrderWithEurUsdRate(accountId: string, orderId: string): Promise<number> {
  await db
    .insertInto("fx_rates")
    .values({ pair: "EURUSD", ts: FILL_TIME, rate: RATE_EURUSD, source: TEST_SOURCE })
    .execute();
  const quote = fxQuote("USD", "EUR", { EURUSD: RATE_EURUSD, GBPUSD: "1", USDJPY: "1" });
  const expectedEur = applyFx({
    amountFromMinor: EXCHANGE_USD_CENTS,
    from: "USD",
    to: "EUR",
    rate: quote,
    spreadBps: FX_SPREAD_BPS,
  });
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    const lockedOrder = await lockAccountFxOrder(trx, { accountId, orderId });
    expect(lockedOrder).toBeDefined();
    await fillFxOrderInTx(trx, {
      order: lockedOrder!,
      rate: formatFxRate(quote, FX_SPREAD_BPS),
      amountTo: expectedEur,
      filledAt: FILL_TIME,
    });
  });
  return expectedEur;
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
  await cleanupTestData();

  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new Date(wallNowMs),
    marketClock: () => new Date(marketNowMs),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

beforeEach(async () => {
  wallNowMs = BASE_TIME_MS;
  marketNowMs = BASE_TIME_MS;
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  await redis.set("market:us:status", "open");
  await db.deleteFrom("fx_rates").where("source", "=", TEST_SOURCE).execute();
});

afterAll(async () => {
  await app.close();
  await cleanupTestData();
  await redis.flushdb();
  await redis.quit();
  await closeDb(db);
});

describe("POST & GET /api/v1/trading/fx-orders — placement & idempotency", () => {
  it("places USD->EUR order, posts fx_hold journal, stays idempotent on replay, and reconciles cleanly", async () => {
    const { cookie } = await createUserCookie("fx-place");
    const accountId = await openInternationalForUser(cookie);

    const created = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-1", from: "USD", to: "EUR", amount: EXCHANGE_USD_CENTS },
    });
    expect(created.statusCode).toBe(HTTP.created);
    const order = created.json() as { id: string; status: string };
    expect(order).toMatchObject({
      accountId,
      clientOrderId: "fx-1",
      from: "USD",
      to: "EUR",
      amount: EXCHANGE_USD_CENTS,
      amountTo: null,
      rate: null,
      status: "pending",
      placedAt: new Date(BASE_TIME_MS).toISOString(),
      filledAt: null,
    });

    const holdJournal = await db
      .selectFrom("ledger_journals")
      .select(["kind", "ref_type", "ref_id", "idempotency_key"])
      .where("idempotency_key", "=", `fx_hold:${order.id}`)
      .executeTakeFirst();
    expect(holdJournal).toMatchObject({ kind: "fx_hold", ref_type: "fx_order", ref_id: order.id });
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    const replay = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-1", from: "USD", to: "EUR", amount: EXCHANGE_USD_CENTS },
    });
    expect(replay.statusCode).toBe(HTTP.ok);
    expect(replay.json()).toEqual(order);

    const conflict = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-1", from: "USD", to: "GBP", amount: EXCHANGE_USD_CENTS },
    });
    expect(conflict.statusCode).toBe(HTTP.conflict);
    expect(conflict.json()).toMatchObject({ code: "ORDER_IDEMPOTENCY_KEY_REUSED" });

    const listed = await call("GET", FX_ORDERS_PATH, { cookie });
    expect(listed.statusCode).toBe(HTTP.ok);
    expect(listed.json()).toEqual({ orders: [order] });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("POST & GET /api/v1/trading/fx-orders — validation guards", () => {
  it("rejects same currency with 422 FX_SAME_CURRENCY and insufficient funds with 422 FX_CASH_INSUFFICIENT", async () => {
    const { cookie } = await createUserCookie("fx-guards");
    const accountId = await openInternationalForUser(cookie);

    const sameCurrency = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-same", from: "USD", to: "USD", amount: EXCHANGE_USD_CENTS },
    });
    expect(sameCurrency.statusCode).toBe(HTTP.unprocessable);
    expect(sameCurrency.json()).toMatchObject({ code: "FX_SAME_CURRENCY" });

    const tooMuchUsd = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-broke-usd", from: "USD", to: "EUR", amount: HUGE_USD_CENTS },
    });
    expect(tooMuchUsd.statusCode).toBe(HTTP.unprocessable);
    expect(tooMuchUsd.json()).toMatchObject({ code: "FX_CASH_INSUFFICIENT" });

    const emptyEur = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-broke-eur", from: "EUR", to: "USD", amount: SMALL_EUR_CENTS },
    });
    expect(emptyEur.statusCode).toBe(HTTP.unprocessable);
    expect(emptyEur.json()).toMatchObject({ code: "FX_CASH_INSUFFICIENT" });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("returns 404 when placing without an international account and empty list on GET", async () => {
    const { cookie } = await createUserCookie("fx-no-acct");

    const listed = await call("GET", FX_ORDERS_PATH, { cookie });
    expect(listed.statusCode).toBe(HTTP.ok);
    expect(listed.json()).toEqual({ orders: [] });

    const placed = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-no-acct", from: "USD", to: "EUR", amount: EXCHANGE_USD_CENTS },
    });
    expect(placed.statusCode).toBe(HTTP.notFound);
    expect(placed.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("DELETE /api/v1/trading/fx-orders/:id — cancel & isolation", () => {
  it("cancels a pending order with fx_release and hides other users' or missing orders behind 404", async () => {
    const owner = await createUserCookie("fx-cancel-owner");
    const other = await createUserCookie("fx-cancel-other");
    const accountId = await openInternationalForUser(owner.cookie);
    await openInternationalForUser(other.cookie);

    const created = await call("POST", FX_ORDERS_PATH, {
      cookie: owner.cookie,
      body: { clientOrderId: "fx-c-1", from: "USD", to: "EUR", amount: EXCHANGE_USD_CENTS },
    });
    expect(created.statusCode).toBe(HTTP.created);
    const pendingId = (created.json() as { id: string }).id;

    const otherDelete = await call("DELETE", `${FX_ORDERS_PATH}/${pendingId}`, { cookie: other.cookie });
    expect(otherDelete.statusCode).toBe(HTTP.notFound);
    expect(otherDelete.json()).toMatchObject({ code: "FX_ORDER_NOT_FOUND" });

    const missingDelete = await call("DELETE", `${FX_ORDERS_PATH}/${MISSING_ORDER_ID}`, { cookie: owner.cookie });
    expect(missingDelete.statusCode).toBe(HTTP.notFound);
    expect(missingDelete.json()).toMatchObject({ code: "FX_ORDER_NOT_FOUND" });

    const cancelled = await call("DELETE", `${FX_ORDERS_PATH}/${pendingId}`, { cookie: owner.cookie });
    expect(cancelled.statusCode).toBe(HTTP.ok);
    expect(cancelled.json()).toMatchObject({ id: pendingId, status: "cancelled" });

    const releaseJournal = await db
      .selectFrom("ledger_journals")
      .select(["kind", "ref_type", "ref_id"])
      .where("idempotency_key", "=", `fx_release:${pendingId}`)
      .executeTakeFirst();
    expect(releaseJournal).toMatchObject({ kind: "fx_release", ref_type: "fx_order", ref_id: pendingId });
    expect(await reconcileAccount(db, accountId)).toEqual([]);

    const cancelAgain = await call("DELETE", `${FX_ORDERS_PATH}/${pendingId}`, { cookie: owner.cookie });
    expect(cancelAgain.statusCode).toBe(HTTP.conflict);
    expect(cancelAgain.json()).toMatchObject({ code: "FX_ORDER_NOT_PENDING" });
  });
});

describe("DELETE filled FX order & GET account detail after fill", () => {
  it("rejects deleting a filled order with 409 FX_ORDER_NOT_PENDING and exposes EUR wallet & navUsdCents", async () => {
    const { cookie } = await createUserCookie("fx-filled-detail");
    const accountId = await openInternationalForUser(cookie);

    const created = await call("POST", FX_ORDERS_PATH, {
      cookie,
      body: { clientOrderId: "fx-c-2", from: "USD", to: "EUR", amount: EXCHANGE_USD_CENTS },
    });
    expect(created.statusCode).toBe(HTTP.created);
    const filledOrderId = (created.json() as { id: string }).id;
    const expectedEur = await fillOrderWithEurUsdRate(accountId, filledOrderId);

    const deleteFilled = await call("DELETE", `${FX_ORDERS_PATH}/${filledOrderId}`, { cookie });
    expect(deleteFilled.statusCode).toBe(HTTP.conflict);
    expect(deleteFilled.json()).toMatchObject({ code: "FX_ORDER_NOT_PENDING" });

    const detail = await call("GET", `/accounts/${accountId}`, { cookie });
    expect(detail.statusCode).toBe(HTTP.ok);
    const expectedEurUsdValue = applyFx({
      amountFromMinor: expectedEur,
      from: "EUR",
      to: "USD",
      rate: fxQuote("EUR", "USD", { EURUSD: RATE_EURUSD, GBPUSD: "1", USDJPY: "1" }),
      spreadBps: 0,
    });
    expect(detail.json()).toMatchObject({
      kind: "international",
      id: accountId,
      navUsdCents: INTERNATIONAL_INITIAL_CASH - EXCHANGE_USD_CENTS + expectedEurUsdValue,
      wallets: [
        { currency: "USD", available: INTERNATIONAL_INITIAL_CASH - EXCHANGE_USD_CENTS, held: 0 },
        { currency: "EUR", available: expectedEur, held: 0 },
        { currency: "GBP", available: 0, held: 0 },
        { currency: "JPY", available: 0, held: 0 },
      ],
    });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});

describe("GET /api/v1/trading/fx-rates", () => {
  it("returns the latest fx_rates per pair and max asOf timestamp", async () => {
    const { cookie } = await createUserCookie("fx-rates");
    const olderTs = new Date("2030-05-06T12:00:00.000Z");
    const newerTs = new Date("2030-05-06T14:10:00.000Z");
    await db
      .insertInto("fx_rates")
      .values([
        { pair: "EURUSD", ts: olderTs, rate: "1.08000000", source: TEST_SOURCE },
        { pair: "EURUSD", ts: newerTs, rate: RATE_EURUSD, source: TEST_SOURCE },
        { pair: "GBPUSD", ts: olderTs, rate: "1.25000000", source: TEST_SOURCE },
        { pair: "USDJPY", ts: newerTs, rate: "150.50000000", source: TEST_SOURCE },
      ])
      .execute();

    const response = await call("GET", "/trading/fx-rates", { cookie });
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json()).toEqual({
      rates: {
        EURUSD: RATE_EURUSD,
        GBPUSD: "1.25000000",
        USDJPY: "150.50000000",
      },
      asOf: newerTs.toISOString(),
    });
  });
});
