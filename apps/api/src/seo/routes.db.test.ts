import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BLOG_MARKET_VIEW_DISCLAIMER } from "@gemtrade/contracts";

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
  await db.deleteFrom("blog_posts").where("slug", "like", "wseo-%").execute();
  await db.deleteFrom("blog_images").where("sha256", "=", "wseo-cover").execute();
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

const HOUR_MS = 3_600_000;
let coverId = "";

async function seedBlog(): Promise<void> {
  await db.deleteFrom("blog_posts").where("slug", "like", "wseo-%").execute();
  await db.deleteFrom("blog_images").where("sha256", "=", "wseo-cover").execute();
  const image = await db
    .insertInto("blog_images")
    .values({ sha256: "wseo-cover", mime: "image/png", size_bytes: 8, bytes: Buffer.from("89504e470d0a1a0a", "hex") })
    .returning("id")
    .executeTakeFirstOrThrow();
  coverId = image.id;
  const base = { body_md: "Thân **bài**", symbols: [] as string[], status: "scheduled" };
  await db
    .insertInto("blog_posts")
    .values([
      { ...base, slug: "wseo-view", title: "Nhận định <b>tuần</b>", summary: "Tóm tắt & nhận định", category: "market_view", publish_at: new Date(NOW.getTime() - HOUR_MS), cover_image_id: coverId },
      { ...base, slug: "wseo-later", title: "Bài chưa đăng", summary: "", category: "guide", publish_at: new Date(NOW.getTime() + HOUR_MS) },
      { ...base, slug: "wseo-hidden", title: "Bài đã ẩn", summary: "", category: "guide", status: "hidden", publish_at: new Date(NOW.getTime() - HOUR_MS) },
      { ...base, slug: "wseo-draft", title: "Bài nháp", summary: "", category: "guide", status: "draft", publish_at: null },
    ])
    .execute();
}

async function page(url: string) {
  const app = build(TEMPLATE);
  await app.ready();
  const res = await app.inject({ method: "GET", url: `${API_PREFIX}${url}` });
  await app.close();
  return res;
}

describe("GET /page/blog and /page/blog/:slug (BR-159, BR-158)", () => {
  it("lists only published titles on /page/blog", async () => {
    await seedBlog();
    const res = await page("/page/blog");
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.body).toContain("Nhận định &lt;b&gt;tuần&lt;/b&gt;");
    expect(res.body).toContain('href="/blog/wseo-view"');
    expect(res.body).not.toContain("Bài chưa đăng");
    expect(res.body).not.toContain("Bài đã ẩn");
    expect(res.body).not.toContain("Bài nháp");
  });

  it("renders the post head tags, the disclaimer and an escaped title", async () => {
    await seedBlog();
    const res = await page("/page/blog/wseo-view");
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.body).toContain("<title>Nhận định &lt;b&gt;tuần&lt;/b&gt; — GemTrade</title>");
    expect(res.body).toContain('<meta name="description" content="Tóm tắt &amp; nhận định" />');
    expect(res.body).toContain(`<meta property="og:image" content="${ORIGIN}/api/v1/blog/images/${coverId}" />`);
    expect(res.body).toContain('<meta property="og:type" content="article" />');
    expect(res.body).toContain(`<link rel="canonical" href="${ORIGIN}/blog/wseo-view" />`);
    expect(res.body).toContain(`<meta property="article:published_time" content="${new Date(NOW.getTime() - HOUR_MS).toISOString()}" />`);
    expect(res.body).toContain(BLOG_MARKET_VIEW_DISCLAIMER);
    expect(res.body).toContain("<strong>bài</strong>");
    expect(res.body).not.toContain("<b>tuần</b>");
  });

  it("answers 404 for an unpublished or unknown slug", async () => {
    await seedBlog();
    expect((await page("/page/blog/wseo-later")).statusCode).toBe(HTTP.notFound);
    expect((await page("/page/blog/wseo-hidden")).statusCode).toBe(HTTP.notFound);
    expect((await page("/page/blog/wseo-draft")).statusCode).toBe(HTTP.notFound);
    expect((await page("/page/blog/wseo-none")).statusCode).toBe(HTTP.notFound);
  });
});
