import { BLOG_MARKET_VIEW_DISCLAIMER, type BlogPostPublic, type BlogPostSummary } from "@gemtrade/contracts";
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
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-blog-public.example";
const PREFIX = "WBPU";
const NOW = new Date("2030-03-08T03:45:00.000Z"); // 10:45 VN
const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const HTTP = { ok: 200, notFound: 404 } as const;
const PAGE_SIZE = 2;
// Distinct from the admin-route test so the shared sha256 index never collides between files.
const IMAGE_BYTES = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("public-blog-image")]);

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let authorId: string;

interface PostSeed {
  readonly slug: string;
  readonly status?: "draft" | "scheduled" | "hidden";
  readonly publishAt?: Date | null;
  readonly category?: string;
  readonly symbols?: readonly string[];
  readonly coverImageId?: string | null;
}

async function post(seed: PostSeed): Promise<string> {
  const row = await db
    .insertInto("blog_posts")
    .values({
      slug: seed.slug,
      title: `Bài ${seed.slug}`,
      summary: `Tóm tắt ${seed.slug}`,
      body_md: "# Mở đầu\n\nNội dung <script>alert(1)</script>",
      category: seed.category ?? "guide",
      symbols: [...(seed.symbols ?? [])],
      status: seed.status ?? "scheduled",
      publish_at: seed.publishAt === undefined ? new Date(NOW.getTime() - HOUR_MS) : seed.publishAt,
      cover_image_id: seed.coverImageId ?? null,
      author_id: authorId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function get(url: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}${url}`, headers: { origin: APP_ORIGIN } });
}

async function wipe(): Promise<void> {
  await db.deleteFrom("blog_posts").where("slug", "like", "wbpu-%").execute();
  await db.deleteFrom("blog_images").where("sha256", "=", "wbpu-image").execute();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await wipe();
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: `${PREFIX}A`, exchange: "HOSE", kind: "stock" });
  await createTestInstrument(db, { symbol: `${PREFIX}B`, exchange: "HOSE", kind: "stock" });
  authorId = await createVerifiedTestUser(db, `author@${DOMAIN}`);
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => NOW,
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
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("public blog read-time publishing (R5, BR-156, RF1)", () => {
  it("shows a post due one second ago or exactly now, hides one due in one second", async () => {
    await post({ slug: "wbpu-past", publishAt: new Date(NOW.getTime() - SECOND_MS) });
    await post({ slug: "wbpu-now", publishAt: NOW });
    await post({ slug: "wbpu-future", publishAt: new Date(NOW.getTime() + SECOND_MS) });

    const list = (await get("/blog/posts")).json<{ items: BlogPostSummary[] }>();
    expect(list.items.map((item) => item.slug).filter((slug) => slug.startsWith("wbpu-"))).toEqual(["wbpu-now", "wbpu-past"]);
    expect((await get("/blog/posts/wbpu-past")).statusCode).toBe(HTTP.ok);
    expect((await get("/blog/posts/wbpu-now")).statusCode).toBe(HTTP.ok);
    const future = await get("/blog/posts/wbpu-future");
    expect(future.statusCode).toBe(HTTP.notFound);
    expect(future.json()).toMatchObject({ code: "BLOG_POST_NOT_FOUND" });
  });

  it("never shows a hidden post or a draft", async () => {
    await post({ slug: "wbpu-hidden", status: "hidden" });
    await post({ slug: "wbpu-draft", status: "draft", publishAt: null });
    expect((await get("/blog/posts/wbpu-hidden")).statusCode).toBe(HTTP.notFound);
    expect((await get("/blog/posts/wbpu-draft")).statusCode).toBe(HTTP.notFound);
    const slugs = (await get("/blog/posts")).json<{ items: BlogPostSummary[] }>().items.map((item) => item.slug);
    expect(slugs).not.toContain("wbpu-hidden");
    expect(slugs).not.toContain("wbpu-draft");
  });
});

describe("public blog list filters and paging", () => {
  it("filters by category and by tagged symbol", async () => {
    await post({ slug: "wbpu-view", category: "market_view", symbols: [`${PREFIX}A`] });
    await post({ slug: "wbpu-guide", category: "guide" });
    const views = (await get("/blog/posts?category=market_view")).json<{ items: BlogPostSummary[] }>();
    expect(views.items.map((item) => item.slug)).toContain("wbpu-view");
    expect(views.items.map((item) => item.slug)).not.toContain("wbpu-guide");
    const tagged = (await get(`/blog/posts?symbol=${PREFIX}A`)).json<{ items: BlogPostSummary[] }>();
    expect(tagged.items.map((item) => item.slug)).toEqual(["wbpu-view"]);
  });

  it("pages with a keyset cursor without duplicates or gaps", async () => {
    for (const minute of ["1", "2", "3", "4"]) {
      await post({ slug: `wbpu-p${minute}`, symbols: [`${PREFIX}A`], publishAt: new Date(NOW.getTime() - Number(minute) * MINUTE_MS) });
    }
    const first = (await get(`/blog/posts?symbol=${PREFIX}A&limit=${String(PAGE_SIZE)}`)).json<{ items: BlogPostSummary[]; nextCursor: string }>();
    const second = (
      await get(`/blog/posts?symbol=${PREFIX}A&limit=${String(PAGE_SIZE)}&cursor=${first.nextCursor}`)
    ).json<{ items: BlogPostSummary[]; nextCursor: string | null }>();
    expect([...first.items, ...second.items].map((item) => item.slug)).toEqual(["wbpu-p1", "wbpu-p2", "wbpu-p3", "wbpu-p4"]);
    expect(second.nextCursor).toBeNull();
  });

  it("breaks publish-time ties by id across pages and refuses a foreign cursor", async () => {
    const sameTime = new Date(NOW.getTime() - MINUTE_MS);
    for (const name of ["t1", "t2", "t3"]) await post({ slug: `wbpu-${name}`, symbols: [`${PREFIX}B`], publishAt: sameTime });
    const path = `/blog/posts?symbol=${PREFIX}B&limit=${String(PAGE_SIZE)}`;
    const first = (await get(path)).json<{ items: BlogPostSummary[]; nextCursor: string }>();
    const second = (await get(`${path}&cursor=${first.nextCursor}`)).json<{ items: BlogPostSummary[] }>();
    const slugs = [...first.items, ...second.items].map((item) => item.slug);
    expect(slugs.toSorted()).toEqual(["wbpu-t1", "wbpu-t2", "wbpu-t3"]);
    expect((await get(`${path}&cursor=bm90LWEtY3Vyc29y`)).json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });
});

describe("public blog post body, disclaimer and images (BR-158, RF4)", () => {
  it("market_view carries the exact disclaimer, guide carries none, body is sanitized", async () => {
    await post({ slug: "wbpu-mv", category: "market_view" });
    await post({ slug: "wbpu-g", category: "guide" });
    const view = (await get("/blog/posts/wbpu-mv")).json<BlogPostPublic>();
    expect(view.disclaimer).toBe(BLOG_MARKET_VIEW_DISCLAIMER);
    expect(view.html).toContain("<h2>Mở đầu</h2>");
    expect(view.html).not.toContain("<script");
    expect(view.author).toEqual({ displayName: expect.any(String) as string });
    expect((await get("/blog/posts/wbpu-g")).json<BlogPostPublic>().disclaimer).toBeNull();
  });

  it("serves image bytes immutably with nosniff, 404 for an unknown id", async () => {
    const image = await db
      .insertInto("blog_images")
      .values({ sha256: "wbpu-image", mime: "image/png", size_bytes: IMAGE_BYTES.length, bytes: IMAGE_BYTES })
      .returning("id")
      .executeTakeFirstOrThrow();
    await post({ slug: "wbpu-cover", coverImageId: image.id });
    const res = await get(`/blog/images/${image.id}`);
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.rawPayload.equals(IMAGE_BYTES)).toBe(true);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect((await get("/blog/posts/wbpu-cover")).json<BlogPostPublic>().cover).toEqual({ id: image.id, url: `/api/v1/blog/images/${image.id}` });

    const missing = await get("/blog/images/7d1f0b2e-1111-4a4a-9a9a-000000000009");
    expect(missing.statusCode).toBe(HTTP.notFound);
    expect(missing.json()).toMatchObject({ code: "BLOG_IMAGE_NOT_FOUND" });
  });
});
