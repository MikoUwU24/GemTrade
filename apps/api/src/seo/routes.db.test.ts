import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const NOW = new Date("2030-03-08T03:45:00.000Z");
const ORIGIN = "https://gemtrade.test";
const HTTP = { ok: 200, badRequest: 400, notFound: 404 } as const;
const TEMPLATE = '<!doctype html><html><head><title>GemTrade</title></head><body><div id="root"></div></body></html>';

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);

function build(indexHtml?: string): FastifyInstance {
  return buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => new FakeClock(NOW).now(),
    appOrigin: ORIGIN,
    ...(indexHtml === undefined ? {} : { indexHtml }),
  });
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await db.deleteFrom("news_sources").execute();
  await db.insertInto("news_sources").values({ id: "wseo-vn", name: "Vietstock", region: "vn", feed_url: "https://feed.test/seo.rss", language: "vi" }).execute();
  await db
    .insertInto("news_items")
    .values({ source_id: "wseo-vn", region: "vn", url: "https://news.test/seo", title: "FPT & HPG <tăng>", title_key: "seo", language: "vi", published_at: NOW, fetched_at: NOW })
    .execute();
});

afterAll(async () => {
  await db.deleteFrom("news_sources").execute();
  await redis.quit();
  await closeDb(db);
});

describe("GET /page/:name (BR-159)", () => {
  it("serves the home page with head tags and an escaped headline", async () => {
    const app = build(TEMPLATE);
    await app.ready();
    const res = await app.inject({ method: "GET", url: `${API_PREFIX}/page/home` });
    await app.close();
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
    expect(res.body).toContain('<meta property="og:title"');
    expect(res.body).toContain("FPT &amp; HPG &lt;tăng&gt;");
  });

  it("answers 404 when WEB_INDEX_HTML is not configured, and for an unknown page", async () => {
    const app = build();
    await app.ready();
    const missing = await app.inject({ method: "GET", url: `${API_PREFIX}/page/home` });
    const unknown = await app.inject({ method: "GET", url: `${API_PREFIX}/page/admin` });
    await app.close();
    expect(missing.statusCode).toBe(HTTP.notFound);
    expect(unknown.statusCode).toBe(HTTP.badRequest);
  });
});
