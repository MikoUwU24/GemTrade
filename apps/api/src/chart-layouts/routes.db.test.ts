import { randomUUID } from "node:crypto";
import { CHART_DRAWING_SYMBOLS_MAX, DEFAULT_CHART_LAYOUT, SYMBOL_MAX_LENGTH, type ChartLayout, type Drawing } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createTestFutureContract, createTestInstrument, createVerifiedTestUser, deleteTestInstruments, deleteTestUsers } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const ORIGIN = "http://app.test";
const DOMAIN = "s13-layout.example";
const PREFIX = "S13CL";
const SYMBOL = `${PREFIX}A`;
const EXTRA_SYMBOL = `${PREFIX}B`;
const ALIAS = "VN30F1M";
const EARLY_FUTURE = `${PREFIX}F1`;
const LATER_FUTURE = `${PREFIX}F2`;
const NOW = new Date("2030-03-04T03:05:30.000Z");
const ROLLOVER_MS = 172_800_000;
const clock = new FakeClock(NOW);
const db = createDb(DATABASE_URL);
const redis = new Redis(VALKEY_URL);
const SEEDED_SYMBOLS = Array.from({ length: CHART_DRAWING_SYMBOLS_MAX }, (_, index) => `${PREFIX}${index}`);
const CONTENDING_WRITES = 2;
const HTTP = { ok: 200, created: 201, badRequest: 400, unauthorized: 401, forbidden: 403, notFound: 404, stale: 412, unprocessable: 422 };
let app: FastifyInstance;

function drawing(drawnAt = "2030-01-10T02:05:00.000Z"): Drawing {
  return { id: randomUUID(), kind: "horizontal_line", points: [{ time: drawnAt, price: 44_500 }], style: { color: "#112233", width: 2 }, drawnAt };
}

function withDrawings(drawings = [drawing()]): ChartLayout {
  return { ...DEFAULT_CHART_LAYOUT, drawings };
}

async function user(name: string) {
  const id = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  const token = randomUUID();
  await db.insertInto("sessions").values({ user_id: id, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" }).execute();
  return { id, cookie: `gt_session=${token}` };
}

function get(symbol: string, cookie?: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}/chart-layouts/${symbol}`, headers: cookie === undefined ? {} : { cookie } });
}

function put(symbol: string, layout: ChartLayout, auth: { cookie?: string; version?: number; expectedUser?: string } = {}) {
  const { cookie, version, expectedUser } = auth;
  return app.inject({ method: "PUT", url: `${API_PREFIX}/chart-layouts/${symbol}`, payload: layout,
    headers: { origin: ORIGIN, ...(cookie === undefined ? {} : { cookie }), ...(version === undefined ? {} : { "if-match": `"${version}"` }),
      ...(expectedUser === undefined ? {} : { "x-expected-user": expectedUser }) } });
}

async function seedLayouts(userId: string, symbols: readonly string[]) {
  await db.insertInto("chart_layouts").values(symbols.map((symbol) => ({ user_id: userId, symbol, instrument_symbol: symbol, layout: JSON.stringify(withDrawings()), drawing_count: 1 }))).execute();
}

async function waitForContendingWrites() {
  await vi.waitFor(async () => {
    const result = await sql`select query from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'
        and (query like 'insert into "chart_layouts"%' or query like 'select "id" from "users"%for update')`.execute(db);
    expect(result.rows).toHaveLength(CONTENDING_WRITES);
  }, { timeout: 5_000 });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [SYMBOL, EXTRA_SYMBOL, ...SEEDED_SYMBOLS]) {
    await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  }
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => clock.now(), marketClock: () => clock.now(), appOrigin: ORIGIN });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db.deleteFrom("adjustment_events").where("symbol", "=", SYMBOL).execute();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

it("creates then reads a private layout with the same ETag", async () => {
  const { cookie } = await user("owner");
  const other = await user("other");
  const layout = withDrawings();
  expect((await get(SYMBOL, cookie)).json()).toMatchObject({ code: "CHART_LAYOUT_NOT_FOUND" });
  const created = await put(SYMBOL, layout, { cookie });
  expect(created.statusCode).toBe(HTTP.created);
  expect(created.headers.etag).toBe('"1"');
  const found = await get(SYMBOL, cookie);
  expect(found.statusCode).toBe(HTTP.ok);
  expect(found.headers.etag).toBe('"1"');
  expect(found.json()).toMatchObject({ symbol: SYMBOL, version: 1, layout });
  expect((await get(SYMBOL, other.cookie)).statusCode).toBe(HTTP.notFound);
});

it("saves a dotted US ticker and comparison and rejects overlong layout identifiers", async () => {
  const { id, cookie } = await user("us-layout");
  const ticker = "BRK.B.US";
  const layout = { ...DEFAULT_CHART_LAYOUT, compare: ["AAPL.US", SYMBOL] };
  await db.insertInto("instruments")
    .values({ symbol: ticker, exchange: "NYSE", kind: "stock", price_scale: 2, market: "us", currency: "USD" })
    .execute();
  try {
    expect((await put(ticker, layout, { cookie })).statusCode).toBe(HTTP.created);
    expect((await get(ticker, cookie)).json()).toMatchObject({ symbol: ticker, layout });
    const tooLong = "A".repeat(SYMBOL_MAX_LENGTH + 1);
    expect((await get(tooLong, cookie)).statusCode).toBe(HTTP.badRequest);
  } finally {
    await db.deleteFrom("chart_layouts").where("user_id", "=", id).where("symbol", "=", ticker).execute();
    await db.deleteFrom("instruments").where("symbol", "=", ticker).execute();
  }
});

it("rejects a stale tab using the current cookie for another user at the same version", async () => {
  const previous = await user("previous-signin");
  const current = await user("current-signin");
  await put(SYMBOL, DEFAULT_CHART_LAYOUT, { cookie: current.cookie });
  const wrong = await put(SYMBOL, withDrawings(), { cookie: current.cookie, version: 1, expectedUser: previous.id });
  expect(wrong.statusCode).toBe(HTTP.forbidden);
  expect((await get(SYMBOL, current.cookie)).json()).toMatchObject({ version: 1, layout: DEFAULT_CHART_LAYOUT });
});

it("keeps an alias layout separate from its contract through rollover", async () => {
  const { cookie } = await user("future-alias");
  await createTestFutureContract(db, { symbol: EARLY_FUTURE, lastTradingDate: "2030-03-05" });
  await createTestFutureContract(db, { symbol: LATER_FUTURE, lastTradingDate: "2030-03-20" });
  const aliasLayout = withDrawings();
  expect((await put(ALIAS, aliasLayout, { cookie })).statusCode).toBe(HTTP.created);
  expect((await put(EARLY_FUTURE, DEFAULT_CHART_LAYOUT, { cookie })).statusCode).toBe(HTTP.created);
  clock.advance(ROLLOVER_MS);
  try {
    expect((await get(ALIAS, cookie)).json()).toMatchObject({ symbol: ALIAS, version: 1, layout: aliasLayout });
  } finally {
    clock.advance(-ROLLOVER_MS);
  }
});

it("RF1 rejects a stale version and create-only PUT, preserving the saved layout", async () => {
  const { id, cookie } = await user("version");
  await put(SYMBOL, DEFAULT_CHART_LAYOUT, { cookie });
  const layout = { ...DEFAULT_CHART_LAYOUT, chartType: "line" as const };
  const saved = await put(SYMBOL, layout, { cookie, version: 1 });
  expect(saved.statusCode).toBe(HTTP.ok);
  expect(saved.headers.etag).toBe('"2"');
  for (const version of [1, undefined]) {
    const rejected = await put(SYMBOL, DEFAULT_CHART_LAYOUT, { cookie, version });
    expect(rejected.statusCode).toBe(HTTP.stale);
    expect(rejected.json()).toMatchObject({ code: "CHART_LAYOUT_VERSION_CONFLICT", current: { version: 2, layout } });
  }
  const row = await db.selectFrom("chart_layouts").select(["version", "layout"]).where("user_id", "=", id).where("symbol", "=", SYMBOL).executeTakeFirstOrThrow();
  expect(row).toEqual({ version: 2, layout });
});

it("RF2 rejects 201 drawings", async () => {
  const { cookie } = await user("drawing-cap");
  const drawings = Array.from({ length: 201 }, () => drawing());
  const rejected = await put(SYMBOL, withDrawings(drawings), { cookie });
  expect(rejected.statusCode).toBe(HTTP.badRequest);
  expect(rejected.json()).toMatchObject({ code: "VALIDATION_FAILED" });
});

it("RF2 caps symbols with drawings at 50 and allows empty layouts and edits", async () => {
  const { id, cookie } = await user("symbol-cap");
  await seedLayouts(id, SEEDED_SYMBOLS);
  const rejected = await put(SYMBOL, withDrawings(), { cookie });
  expect(rejected.statusCode).toBe(HTTP.unprocessable);
  expect(rejected.json()).toMatchObject({ code: "CHART_DRAWING_SYMBOL_LIMIT" });
  expect((await put(SYMBOL, DEFAULT_CHART_LAYOUT, { cookie })).statusCode).toBe(HTTP.created);
  expect((await put(SEEDED_SYMBOLS[0]!, withDrawings(), { cookie, version: 1 })).statusCode).toBe(HTTP.ok);
});

it("RF2 serializes two concurrent attempts to claim the 50th slot", async () => {
  const { id, cookie } = await user("concurrency");
  await seedLayouts(id, SEEDED_SYMBOLS.slice(1));
  let pending!: Promise<readonly { statusCode: number }[]>;
  try {
    await db.transaction().execute(async (trx) => {
      // Allow both transactions to read, then hold their inserts at the table lock.
      await sql`lock table chart_layouts in share mode`.execute(trx);
      pending = Promise.all([put(SYMBOL, withDrawings(), { cookie }), put(EXTRA_SYMBOL, withDrawings(), { cookie })]);
      await waitForContendingWrites();
    });
  } finally {
    await pending;
  }
  const responses = await pending;
  expect(responses.map((response) => response.statusCode).sort()).toEqual([HTTP.created, HTTP.unprocessable]);
});

it("rejects comparing the main symbol and saving an unknown symbol", async () => {
  const { cookie } = await user("invalid");
  const compare = await put(SYMBOL, { ...DEFAULT_CHART_LAYOUT, compare: [SYMBOL] }, { cookie });
  expect(compare.statusCode).toBe(HTTP.unprocessable);
  expect(compare.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  const unknown = await put(`${PREFIX}UNKNOWN`, DEFAULT_CHART_LAYOUT, { cookie });
  expect(unknown.statusCode).toBe(HTTP.notFound);
  expect(unknown.json()).toMatchObject({ code: "INSTRUMENT_NOT_FOUND" });
});

it("publishes the committed symbol version to the owner channel", async () => {
  const { id, cookie } = await user("publish");
  const listener = new Redis(VALKEY_URL);
  const channel = `user:${id}`;
  const received = vi.fn();
  listener.on("message", received);
  try {
    await listener.subscribe(channel);
    await vi.waitFor(async () => { expect((await redis.pubsub("NUMSUB", channel))[1]).toBe(1); });
    expect((await put(SYMBOL, DEFAULT_CHART_LAYOUT, { cookie })).statusCode).toBe(HTTP.created);
    await vi.waitFor(() => { expect(received).toHaveBeenCalledOnce(); });
    expect(JSON.parse(received.mock.calls[0]?.[1])).toEqual({ evt: "chart_layout_changed", id: SYMBOL, version: 1 });
  } finally {
    await listener.quit();
  }
});

it("marks only drawings made before the latest corporate adjustment", async () => {
  const { cookie } = await user("adjustment");
  const older = drawing();
  const newer = drawing("2030-02-10T02:05:00.000Z");
  await db.insertInto("adjustment_events").values({ symbol: SYMBOL, ref_date: "2030-02-01", detected_on: "2030-02-01", factor: "0.9", old_close: 44_500, new_close: 40_050, source: "manual" }).execute();
  await put(SYMBOL, withDrawings([older, newer]), { cookie });
  expect((await get(SYMBOL, cookie)).json()).toMatchObject({ adjustedSince: { [older.id]: "2030-02-01" } });
  expect((await get(SYMBOL, cookie)).json().adjustedSince).not.toHaveProperty(newer.id);
});

it("requires sign-in for both routes", async () => {
  expect((await get(SYMBOL)).statusCode).toBe(HTTP.unauthorized);
  expect((await put(SYMBOL, DEFAULT_CHART_LAYOUT)).statusCode).toBe(HTTP.unauthorized);
});
