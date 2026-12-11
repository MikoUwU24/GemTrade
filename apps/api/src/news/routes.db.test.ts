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
import { sql } from "kysely";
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
const DOMAIN = "api-news.example";
const PREFIX = "WNEW";
const NOW = new Date("2030-03-08T03:45:00.000Z"); // 10:45 VN
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const HTTP = { ok: 200, unauthorized: 401, unprocessable: 422 } as const;
const PAGE_SIZE = 2;
const STALE_DAYS = 8;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function call(url: string, cookie?: string) {
  return app.inject({
    method: "GET",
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

async function signedIn(name: string, watched: readonly string[]): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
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

describe("GET /news (F-29)", () => {
  it("lists newest first with the source name and live tags, and pages with a cursor", async () => {
    await source("wnews-vn", "vn");
    const removed = await item({ sourceId: "wnews-vn", region: "vn", slug: "c", hoursAgo: 3, symbols: ["WNEWA", "WNEWB"] });
    await item({ sourceId: "wnews-vn", region: "vn", slug: "b", hoursAgo: 2 });
    await item({ sourceId: "wnews-vn", region: "vn", slug: "a", hoursAgo: 1, symbols: ["WNEWA"] });
    await db.updateTable("news_item_symbols").set({ removed_at: NOW }).where("news_id", "=", Number(removed)).where("symbol", "=", "WNEWB").execute();

    const first = await call(`/news?limit=${String(PAGE_SIZE)}`);
    expect(first.statusCode).toBe(HTTP.ok);
    expect(first.headers["cache-control"]).toBe("public, max-age=60");
    const page1 = first.json<NewsListResponse>();
    expect(page1.items.map((news) => news.title)).toEqual(["Tin a", "Tin b"]);
    expect(page1.items[0]).toMatchObject({ source: { id: "wnews-vn", name: "Nguồn wnews-vn" }, region: "vn", symbols: ["WNEWA"] });
    expect(page1.nextCursor).not.toBeNull();

    const page2 = (await call(`/news?limit=${String(PAGE_SIZE)}&cursor=${page1.nextCursor ?? ""}`)).json<NewsListResponse>();
    expect(page2.items.map((news) => news.title)).toEqual(["Tin c"]);
    expect(page2.items[0]?.symbols).toEqual(["WNEWA"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("filters by symbol and ignores removed tags", async () => {
    await source("wnews-vn", "vn");
    const tagged = await item({ sourceId: "wnews-vn", region: "vn", slug: "x", hoursAgo: 1, symbols: ["WNEWA"] });
    await item({ sourceId: "wnews-vn", region: "vn", slug: "y", hoursAgo: 2, symbols: ["WNEWB"] });

    expect((await call("/news?symbol=wnewa")).json<NewsListResponse>().items.map((news) => news.title)).toEqual(["Tin x"]);
    await db.updateTable("news_item_symbols").set({ removed_at: NOW }).where("news_id", "=", Number(tagged)).execute();
    expect((await call("/news?symbol=WNEWA")).json<NewsListResponse>().items).toEqual([]);
  });

  it("needs a session for the watchlist filter and returns only watched symbols (RF9)", async () => {
    await source("wnews-vn", "vn");
    await item({ sourceId: "wnews-vn", region: "vn", slug: "w", hoursAgo: 1, symbols: ["WNEWA"] });
    await item({ sourceId: "wnews-vn", region: "vn", slug: "o", hoursAgo: 2, symbols: ["WNEWB"] });

    expect((await call("/news?watchlist=true")).statusCode).toBe(HTTP.unauthorized);
    const cookie = await signedIn("watcher", ["WNEWA"]);
    const res = await call("/news?watchlist=true", cookie);
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.json<NewsListResponse>().items.map((news) => news.title)).toEqual(["Tin w"]);
    expect((await call("/news?watchlist=true&symbol=WNEWB", cookie)).json<NewsListResponse>().items).toEqual([]);
  });

  it("answers 422 NEWS_CURSOR_INVALID for a cursor it did not issue", async () => {
    const res = await call("/news?cursor=bm90LWEtY3Vyc29y");
    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json()).toMatchObject({ code: "NEWS_CURSOR_INVALID" });
  });
});

describe("GET /news/regions (BR-164, RF6)", () => {
  it("shows a region only with an enabled source and an item from the last 7 days", async () => {
    await source("wnews-vn", "vn");
    await source("wnews-us", "us");
    await source("wnews-eu", "eu", false);
    await item({ sourceId: "wnews-vn", region: "vn", slug: "vn-fresh", hoursAgo: 1 });
    await item({ sourceId: "wnews-us", region: "us", slug: "us-stale", hoursAgo: (STALE_DAYS * DAY_MS) / HOUR_MS });
    await item({ sourceId: "wnews-eu", region: "eu", slug: "eu-fresh", hoursAgo: 1 });

    const res = await call("/news/regions");
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.json()).toEqual({ regions: ["vn"] });
  });
});

describe("GET /news keyset cursor", () => {
  it("pages through items that share a timestamp down to the microsecond", async () => {
    await source("wnews-vn", "vn");
    const ids: string[] = [];
    for (const slug of ["m1", "m2", "m3"]) ids.push(await item({ sourceId: "wnews-vn", region: "vn", slug, hoursAgo: 1 }));
    await db
      .updateTable("news_items")
      .set({ published_at: sql`'2030-03-08 02:45:00.123456+00'::timestamptz` })
      .where("id", "in", ids.map(Number))
      .execute();

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? "/news?limit=1" : `/news?limit=1&cursor=${cursor}`;
      const page: NewsListResponse = (await call(query)).json<NewsListResponse>();
      seen.push(...page.items.map((news) => news.title));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen.toSorted()).toEqual(["Tin m1", "Tin m2", "Tin m3"]);
  });
});
