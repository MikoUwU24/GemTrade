import type { NewsListResponse } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
} from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-news-admin.example";
const PREFIX = "WNAD";
const NOW = new Date("2030-03-08T03:45:00.000Z"); // 10:45 VN
const HOUR_MS = 3_600_000;
const HTTP = { ok: 200, noContent: 204, unauthorized: 401, forbidden: 403, notFound: 404 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function call(
  url: string,
  cookie?: string,
  request: { readonly method?: "GET" | "PATCH" | "DELETE"; readonly body?: object } = {},
) {
  const { method = "GET", body } = request;
  return app.inject({
    method,
    ...(body === undefined ? {} : { payload: body }),
    url: `${API_PREFIX}${url}`,
    headers: { origin: APP_ORIGIN, ...(cookie === undefined ? {} : { cookie }) },
  });
}

async function source(id: string, region: string, enabled = true): Promise<void> {
  await db
    .insertInto("news_sources")
    .values({ id, name: `Nguồn ${id}`, region, feed_url: `https://feed.test/${id}.rss`, language: region === "vn" ? "vi" : "en", enabled })
    .execute();
}

async function item(input: {
  readonly sourceId: string;
  readonly region: string;
  readonly slug: string;
  readonly hoursAgo: number;
  readonly symbols?: readonly string[];
}): Promise<string> {
  const publishedAt = new Date(NOW.getTime() - input.hoursAgo * HOUR_MS);
  const row = await db
    .insertInto("news_items")
    .values({
      source_id: input.sourceId,
      region: input.region,
      url: `https://news.test/${input.slug}`,
      title: `Tin ${input.slug}`,
      summary: `Tóm tắt ${input.slug}`,
      title_key: input.slug,
      language: input.region === "vn" ? "vi" : "en",
      published_at: publishedAt,
      fetched_at: publishedAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  for (const symbol of input.symbols ?? []) {
    await db.insertInto("news_item_symbols").values({ news_id: row.id, symbol }).execute();
  }
  return String(row.id);
}

async function signedIn(name: string, watched: readonly string[], admin = false): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  if (admin) await db.updateTable("users").set({ role: "admin" }).where("id", "=", userId).execute();
  const token = `tok-${name}-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" })
    .execute();
  const list = await db.insertInto("watchlists").values({ user_id: userId, name: "Theo dõi" }).returning("id").executeTakeFirstOrThrow();
  for (const [position, symbol] of watched.entries()) {
    await db.insertInto("watchlist_items").values({ watchlist_id: list.id, symbol, position }).execute();
  }
  return `gt_session=${token}`;
}

async function wipe(): Promise<void> {
  await db.deleteFrom("news_sources").execute();
  await deleteTestUsers(db, DOMAIN);
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [`${PREFIX}A`, `${PREFIX}B`]) await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new FakeClock(NOW).now(),
    marketClock: () => NOW,
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

beforeEach(async () => {
  await redis.flushdb();
  await wipe();
});

afterAll(async () => {
  await app.close();
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("admin news routes (F-29, BR-150, BR-153)", () => {
  it("refuses guests (401) and non-admins (403)", async () => {
    expect((await call("/admin/news/sources")).statusCode).toBe(HTTP.unauthorized);
    const user = await signedIn("plain", []);
    expect((await call("/admin/news/sources", user)).statusCode).toBe(HTTP.forbidden);
  });

  it("disabling the only vn source hides the vn tab", async () => {
    await source("wnad-vn", "vn");
    await item({ sourceId: "wnad-vn", region: "vn", slug: "a", hoursAgo: 1 });
    const admin = await signedIn("admin", [], true);
    expect((await call("/news/regions")).json()).toEqual({ regions: ["vn"] });

    const res = await call("/admin/news/sources/wnad-vn", admin, { method: "PATCH", body: { enabled: false } });
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.json()).toMatchObject({ id: "wnad-vn", enabled: false, consecutiveFailures: 0 });
    expect((await call("/news/regions")).json()).toEqual({ regions: [] });
    expect((await call("/admin/news/sources/none", admin, { method: "PATCH", body: { enabled: true } })).json()).toMatchObject({ code: "NEWS_SOURCE_NOT_FOUND" });
  });

  it("removing a tag hides the item from the symbol filter but keeps it in the list (RF10)", async () => {
    await source("wnad-vn", "vn");
    const id = await item({ sourceId: "wnad-vn", region: "vn", slug: "t", hoursAgo: 1, symbols: ["WNADA"] });
    const admin = await signedIn("admin2", [], true);

    const removed = await call(`/admin/news/${id}/symbols/wnada`, admin, { method: "DELETE" });
    expect(removed.statusCode).toBe(HTTP.noContent);
    expect((await call(`/admin/news/${id}/symbols/WNADA`, admin, { method: "DELETE" })).statusCode).toBe(HTTP.noContent);
    expect((await call("/news?symbol=WNADA")).json<NewsListResponse>().items).toEqual([]);
    expect((await call("/news")).json<NewsListResponse>().items.map((news) => news.symbols)).toEqual([[]]);
    expect((await call(`/admin/news/${id}/symbols/OTHER`, admin, { method: "DELETE" })).statusCode).toBe(HTTP.notFound);
  });

  it("lists and toggles the names that tag international news (BR-161)", async () => {
    const admin = await signedIn("alias", [], true);
    const symbol = `${PREFIX}A`;
    await db.insertInto("news_symbol_aliases").values({ symbol, alias: "Marks & Spencer" }).execute();
    const listed = await call(`/admin/news/aliases?symbol=${symbol}`, admin);
    expect(listed.json()).toEqual({ aliases: [{ symbol, alias: "Marks & Spencer", enabled: true }] });

    const url = `/admin/news/aliases/${symbol}/${encodeURIComponent("Marks & Spencer")}`;
    const toggled = await call(url, admin, { method: "PATCH", body: { enabled: false } });
    expect(toggled.statusCode).toBe(HTTP.ok);
    expect(toggled.json()).toMatchObject({ enabled: false });

    const unknown = await call(`/admin/news/aliases/${symbol}/Nobody`, admin, { method: "PATCH", body: { enabled: false } });
    expect(unknown.statusCode).toBe(HTTP.notFound);
    expect(unknown.json()).toMatchObject({ code: "NEWS_ALIAS_NOT_FOUND" });
    expect((await call(`/admin/news/aliases?symbol=${symbol}`)).statusCode).toBe(HTTP.unauthorized);
  });
});
