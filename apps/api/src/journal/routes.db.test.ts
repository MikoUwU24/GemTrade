import { randomUUID } from "node:crypto";

import { CSV_EXPORTS_PER_DAY } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createTestInstrument, createVerifiedTestUser, deleteTestInstruments, deleteTestUsers, ensurePersonalAccounts } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const VALKEY_DB = 15;
const ORIGIN = "http://app.test";
const DOMAIN = "s13-journal.example";
const PREFIX = "S13J";
const SYMBOL = `${PREFIX}A`;
const NOW = new Date("2030-03-08T08:00:00.000Z");
const MARKER = "SECRET-NOTE-MARKER";
const HTTP = { ok: 200, badRequest: 400, notFound: 404 } as const;
const NOTE_LIMIT = 2000;
const ISO_DATE_LENGTH = 10;
// 300 × 27,000 − (200 × 25,000 + 100 × 26,000) − fees (7,500 + 3,900 + 12,150) − tax 8,100
const FIFO_PNL = 468_350;
const db = createDb(DATABASE_URL);
const redis = new Redis(VALKEY_URL);
let app: FastifyInstance;

interface SeedFill { readonly side: "buy" | "sell"; readonly qty: number; readonly price: number; readonly fee: number; readonly tax: number; readonly at: string }

async function user(name: string) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = `tok-${name}-${randomUUID()}`;
  await db.insertInto("sessions").values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" }).execute();
  const accounts = await ensurePersonalAccounts(db, { userId, now: NOW });
  return { ...accounts, userId, cookie: `gt_session=${token}` };
}

async function seedFilledOrder(accountId: string, fill: SeedFill): Promise<string> {
  const placedAt = new Date(fill.at);
  const order = await db.insertInto("orders").values({
    account_id: accountId, client_order_id: randomUUID(), eligible_from: placedAt, market: "HOSE", placed_at: placedAt,
    qty: fill.qty, filled_qty: fill.qty, request_fingerprint: randomUUID(), side: fill.side, symbol: SYMBOL,
    trading_date: fill.at.slice(0, ISO_DATE_LENGTH), type: "LO", limit_price: fill.price, hold_price: fill.side === "buy" ? fill.price : null, status: "filled",
  }).returning("id").executeTakeFirstOrThrow();
  await db.insertInto("fills").values({ order_id: order.id, bar_ts: placedAt, qty: fill.qty, price: fill.price, fee: fill.fee, tax: fill.tax }).execute();
  return order.id;
}

function request(method: "GET" | "PUT", url: string, input: { readonly cookie: string; readonly body?: object }) {
  return app.inject({ method, url: `${API_PREFIX}${url}`, headers: { cookie: input.cookie, origin: ORIGIN }, ...(input.body ? { payload: input.body } : {}) });
}

function note(input: { readonly orderId: string; readonly accountId: string; readonly cookie: string; readonly body: object }) {
  return request("PUT", `/accounts/${input.accountId}/orders/${input.orderId}/note`, { cookie: input.cookie, body: input.body });
}

beforeAll(async () => {
  await redis.select(VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  const clock = new FakeClock(NOW);
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => clock.now(), marketClock: () => clock.now(), appOrigin: ORIGIN });
  await app.ready();
});

beforeEach(async () => { await redis.flushdb(); });

afterAll(async () => {
  await app.close();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("GET /accounts/:id/journal", () => {
  it("builds one FIFO trip with exact pnl, tags and holding sessions", async () => {
    const owner = await user("fifo");
    const first = await seedFilledOrder(owner.base.id, { side: "buy", qty: 200, price: 25_000, fee: 7_500, tax: 0, at: "2030-03-04T03:00:00.000Z" });
    await seedFilledOrder(owner.base.id, { side: "buy", qty: 100, price: 26_000, fee: 3_900, tax: 0, at: "2030-03-05T03:00:00.000Z" });
    await seedFilledOrder(owner.base.id, { side: "sell", qty: 300, price: 27_000, fee: 12_150, tax: 8_100, at: "2030-03-07T03:00:00.000Z" });
    expect((await note({ orderId: first, body: { reason: "breakout", exitPlan: "27k", tag: "swing" }, cookie: owner.cookie, accountId: owner.base.id })).statusCode).toBe(HTTP.ok);

    const response = await request("GET", `/accounts/${owner.base.id}/journal`, { cookie: owner.cookie });
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json() as { trips: { pnl: number; quantity: number; holdingSessions: number }[]; summary: { pnlByTag: Record<string, number> }; notes: { orderId: string }[]; exportsLeftToday: number };
    const pnl = FIFO_PNL;
    expect(body.trips).toEqual([expect.objectContaining({ quantity: 300, pnl, holdingSessions: 3 })]);
    expect(body.summary.pnlByTag).toEqual({ swing: pnl });
    expect(body.notes.map((row) => row.orderId)).toEqual([first]);
    expect(body.exportsLeftToday).toBe(CSV_EXPORTS_PER_DAY);
  });

  it("returns only the trips of the requested period account", async () => {
    const owner = await user("period");
    const older = await db.insertInto("paper_accounts").values({ user_id: owner.userId, kind: "base", initial_cash: 1_000_000_000, status: "closed", period_no: 99, closed_at: NOW })
      .returning("id").executeTakeFirstOrThrow();
    await seedFilledOrder(older.id, { side: "buy", qty: 100, price: 25_000, fee: 0, tax: 0, at: "2030-03-04T03:00:00.000Z" });
    await seedFilledOrder(older.id, { side: "sell", qty: 100, price: 26_000, fee: 0, tax: 0, at: "2030-03-05T03:00:00.000Z" });
    const current = await request("GET", `/accounts/${owner.base.id}/journal`, { cookie: owner.cookie });
    const previous = await request("GET", `/accounts/${older.id}/journal`, { cookie: owner.cookie });
    expect((current.json() as { trips: unknown[] }).trips).toHaveLength(0);
    expect((previous.json() as { trips: unknown[] }).trips).toHaveLength(1);
  });
});

describe("PUT /accounts/:id/orders/:orderId/note", () => {
  it("rejects another user's order and an over-long reason", async () => {
    const owner = await user("owner");
    const stranger = await user("stranger");
    const orderId = await seedFilledOrder(owner.base.id, { side: "buy", qty: 100, price: 25_000, fee: 0, tax: 0, at: "2030-03-04T03:00:00.000Z" });
    expect((await note({ orderId, body: { reason: "x", exitPlan: "", tag: null }, cookie: stranger.cookie, accountId: owner.base.id })).statusCode).toBe(HTTP.notFound);
    expect((await note({ orderId, body: { reason: "x", exitPlan: "", tag: null }, cookie: stranger.cookie, accountId: stranger.base.id })).statusCode).toBe(HTTP.notFound);
    expect((await note({ orderId, body: { reason: "x".repeat(NOTE_LIMIT + 1), exitPlan: "", tag: null }, cookie: owner.cookie, accountId: owner.base.id })).statusCode).toBe(HTTP.badRequest);
  });

  it("RF8: notes never appear in leaderboard, season or performance responses", async () => {
    const owner = await user("private");
    const orderId = await seedFilledOrder(owner.base.id, { side: "buy", qty: 100, price: 25_000, fee: 0, tax: 0, at: "2030-03-04T03:00:00.000Z" });
    expect((await note({ orderId, body: { reason: MARKER, exitPlan: MARKER, tag: "marker" }, cookie: owner.cookie, accountId: owner.base.id })).statusCode).toBe(HTTP.ok);
    const own = await request("GET", `/accounts/${owner.base.id}/journal`, { cookie: owner.cookie });
    expect(own.body).toContain(MARKER);
    const urls = ["/leaderboard?range=1m&kind=personal", "/seasons", "/me/seasons", "/performance?range=1m"];
    for (const url of urls) {
      const response = await request("GET", url, { cookie: owner.cookie });
      expect(response.body, url).not.toContain(MARKER);
    }
  });
});
