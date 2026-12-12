import { BLOG_IMAGE_MAX_BYTES, type BlogPostAdmin } from "@gemtrade/contracts";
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
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-blog-admin.example";
const PREFIX = "WBAD";
const NOW = new Date("2030-03-08T03:45:00.000Z"); // 10:45 VN
const HOUR_MS = 3_600_000;
const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  tooLarge: 413,
  unsupported: 415,
  unprocessable: 422,
} as const;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
// Distinct from the public-route test so the shared sha256 index never collides between files.
const FILE_MARKER = 0xad;
const THREE_MB = 3_000_000;
const SMALL_IMAGE_BYTES = 64;
const BAD_REQUEST = 400;
const POSTS = "/admin/blog/posts";
const postUrl = (id: string): string => `${POSTS}/${id}`;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let current = NOW;
let app: FastifyInstance;

type Method = "GET" | "POST" | "PATCH" | "DELETE";

async function call(
  url: string,
  cookie?: string,
  request: { readonly method?: Method; readonly body?: object } = {},
) {
  const { method = "GET", body } = request;
  return app.inject({
    method,
    ...(body === undefined ? {} : { payload: body }),
    url: `${API_PREFIX}${url}`,
    headers: { origin: APP_ORIGIN, ...(cookie === undefined ? {} : { cookie }) },
  });
}

async function upload(cookie: string, bytes: Buffer, contentType: string) {
  return app.inject({
    method: "POST",
    url: `${API_PREFIX}/admin/blog/images`,
    payload: bytes,
    headers: { origin: APP_ORIGIN, cookie, "content-type": contentType },
  });
}

function pngOfLength(length: number, marker = FILE_MARKER): Buffer {
  const bytes = Buffer.alloc(length);
  PNG_SIGNATURE.copy(bytes);
  bytes[PNG_SIGNATURE.length] = marker;
  return bytes;
}

async function signedIn(name: string, admin = false): Promise<string> {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  if (admin) await db.updateTable("users").set({ role: "admin" }).where("id", "=", userId).execute();
  const token = `tok-${name}-${String(Date.now())}`;
  await db
    .insertInto("sessions")
    .values({ user_id: userId, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" })
    .execute();
  return `gt_session=${token}`;
}

function draft(slug: string, overrides: Record<string, unknown> = {}) {
  return {
    title: `Bài ${slug}`,
    slug,
    summary: "Tóm tắt",
    bodyMd: "## Mở đầu\n\nNội dung",
    category: "guide",
    coverImageId: null,
    symbols: [`${PREFIX}A`],
    ...overrides,
  };
}

async function wipe(): Promise<void> {
  const testUsers = db.selectFrom("users").select("id").where("email", "like", `%@${DOMAIN}`);
  await db.deleteFrom("blog_posts").where("slug", "like", "wbad-%").execute();
  await db.deleteFrom("blog_images").where("uploaded_by", "in", testUsers).execute();
  await deleteTestUsers(db, DOMAIN);
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: `${PREFIX}A`, exchange: "HOSE", kind: "stock" });
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => current,
    marketClock: () => current,
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

beforeEach(async () => {
  current = NOW;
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

describe("admin blog routes (F-30, BR-155, BR-156)", () => {
  it("refuses guests (401) and non-admins (403)", async () => {
    expect((await call(POSTS)).statusCode).toBe(HTTP.unauthorized);
    const user = await signedIn("plain");
    expect((await call(POSTS, user)).statusCode).toBe(HTTP.forbidden);
    expect((await call(POSTS, user, { method: "POST", body: draft("wbad-x") })).statusCode).toBe(HTTP.forbidden);
    // The admin check runs before the body is read, so an oversized upload is refused as 403, not 413.
    expect((await upload(user, pngOfLength(THREE_MB), "image/png")).statusCode).toBe(HTTP.forbidden);
    expect((await call(`${POSTS}?cursor=not-a-cursor`, await signedIn("admin0", true))).statusCode).toBe(BAD_REQUEST);
  });

  it("creates a draft, refuses a taken slug and an unknown symbol", async () => {
    const admin = await signedIn("admin", true);
    const created = await call(POSTS, admin, { method: "POST", body: draft("wbad-one") });
    expect(created.statusCode).toBe(HTTP.created);
    expect(created.json<BlogPostAdmin>()).toMatchObject({ state: "draft", slug: "wbad-one", publishAt: null, contentUpdatedAt: null });

    const taken = await call(POSTS, admin, { method: "POST", body: draft("wbad-one") });
    expect(taken.statusCode).toBe(HTTP.conflict);
    expect(taken.json()).toMatchObject({ code: "BLOG_SLUG_TAKEN" });

    const unknown = await call(POSTS, admin, { method: "POST", body: draft("wbad-two", { symbols: ["NOPE1"] }) });
    expect(unknown.statusCode).toBe(HTTP.unprocessable);
    expect(unknown.json()).toMatchObject({ code: "BLOG_UNKNOWN_SYMBOL" });
  });

});

describe("admin blog state changes (F-30, BR-156)", () => {
  it("schedules, then records the update date only for edits after publication (BR-156)", async () => {
    const admin = await signedIn("admin2", true);
    const { id } = (await call(POSTS, admin, { method: "POST", body: draft("wbad-sched") })).json<BlogPostAdmin>();

    const editedDraft = await call(postUrl(id), admin, { method: "PATCH", body: { bodyMd: "Sửa nháp" } });
    expect(editedDraft.json<BlogPostAdmin>().contentUpdatedAt).toBeNull();

    const publishAt = new Date(NOW.getTime() + HOUR_MS).toISOString();
    const scheduled = await call(postUrl(id), admin, { method: "PATCH", body: { action: "schedule", publishAt } });
    expect(scheduled.json<BlogPostAdmin>()).toMatchObject({ state: "scheduled", publishAt, contentUpdatedAt: null });

    const editedScheduled = await call(postUrl(id), admin, { method: "PATCH", body: { title: "Đổi tên trước giờ đăng" } });
    expect(editedScheduled.json<BlogPostAdmin>().contentUpdatedAt).toBeNull();

    current = new Date(NOW.getTime() + HOUR_MS + HOUR_MS);
    const published = await call(postUrl(id), admin);
    expect(published.json<BlogPostAdmin>().state).toBe("published");

    const symbolsOnly = await call(postUrl(id), admin, { method: "PATCH", body: { symbols: [] } });
    expect(symbolsOnly.json<BlogPostAdmin>().contentUpdatedAt).toBeNull();

    const edited = await call(postUrl(id), admin, { method: "PATCH", body: { bodyMd: "Nội dung mới" } });
    expect(edited.json<BlogPostAdmin>().contentUpdatedAt).toBe(current.toISOString());
  });

  it("publish_now, hide and to_draft move the state; list filters by state", async () => {
    const admin = await signedIn("admin3", true);
    const { id } = (await call(POSTS, admin, { method: "POST", body: draft("wbad-now") })).json<BlogPostAdmin>();
    await call(POSTS, admin, { method: "POST", body: draft("wbad-other") });

    const now = await call(postUrl(id), admin, { method: "PATCH", body: { action: "publish_now" } });
    expect(now.json<BlogPostAdmin>()).toMatchObject({ state: "published", publishAt: NOW.toISOString() });
    current = new Date(NOW.getTime() + HOUR_MS);
    const again = await call(postUrl(id), admin, { method: "PATCH", body: { action: "publish_now" } });
    // Pressing it again on a live post must not move it to the top of the public list.
    expect(again.json<BlogPostAdmin>().publishAt).toBe(NOW.toISOString());
    const listed = await call(`${POSTS}?state=published`, admin);
    expect(listed.json<{ items: BlogPostAdmin[] }>().items.map((post) => post.slug)).toEqual(["wbad-now"]);

    const hidden = await call(postUrl(id), admin, { method: "PATCH", body: { action: "hide" } });
    expect(hidden.json<BlogPostAdmin>().state).toBe("hidden");
    const back = await call(postUrl(id), admin, { method: "PATCH", body: { action: "to_draft" } });
    expect(back.json<BlogPostAdmin>().state).toBe("draft");

    const schedulingWithoutTime = await call(postUrl(id), admin, { method: "PATCH", body: { action: "schedule" } });
    expect(schedulingWithoutTime.statusCode).toBe(BAD_REQUEST);
    const timeWithoutScheduling = await call(postUrl(id), admin, { method: "PATCH", body: { publishAt: NOW.toISOString() } });
    expect(timeWithoutScheduling.statusCode).toBe(BAD_REQUEST);
  });

});

describe("admin blog delete and preview (F-30, R9)", () => {
  it("deletes drafts only and 404s unknown posts", async () => {
    const admin = await signedIn("admin4", true);
    const { id } = (await call(POSTS, admin, { method: "POST", body: draft("wbad-del") })).json<BlogPostAdmin>();
    const publishAt = new Date(NOW.getTime() + HOUR_MS).toISOString();
    await call(postUrl(id), admin, { method: "PATCH", body: { action: "schedule", publishAt } });

    const refused = await call(postUrl(id), admin, { method: "DELETE" });
    expect(refused.statusCode).toBe(HTTP.conflict);
    expect(refused.json()).toMatchObject({ code: "BLOG_POST_NOT_DRAFT" });

    await call(postUrl(id), admin, { method: "PATCH", body: { action: "to_draft" } });
    expect((await call(postUrl(id), admin, { method: "DELETE" })).statusCode).toBe(HTTP.noContent);
    const gone = await call(postUrl(id), admin);
    expect(gone.statusCode).toBe(HTTP.notFound);
    expect(gone.json()).toMatchObject({ code: "BLOG_POST_NOT_FOUND" });
  });

  it("preview returns sanitized HTML from the same renderer", async () => {
    const admin = await signedIn("admin5", true);
    const res = await call("/admin/blog/preview", admin, {
      method: "POST",
      body: { bodyMd: "# Đầu\n\n<script>alert(1)</script>", category: "market_view" },
    });
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.json<{ html: string }>().html).toContain("<h2>Đầu</h2>");
    expect(res.json<{ html: string }>().html).not.toContain("<script");
  });
});

describe("admin blog image upload (BR-157, RF2)", () => {
  it("accepts exactly 2,097,152 bytes, deduplicates by content and refuses one byte more", async () => {
    const admin = await signedIn("img", true);
    const exact = pngOfLength(BLOG_IMAGE_MAX_BYTES);

    const first = await upload(admin, exact, "image/png");
    expect(first.statusCode).toBe(HTTP.created);
    const { id, url } = first.json<{ id: string; url: string }>();
    expect(url).toBe(`/api/v1/blog/images/${id}`);

    const again = await upload(admin, exact, "image/png");
    expect(again.statusCode).toBe(HTTP.ok);
    expect(again.json<{ id: string }>().id).toBe(id);

    const over = await upload(admin, pngOfLength(BLOG_IMAGE_MAX_BYTES + 1), "image/png");
    expect(over.statusCode).toBe(HTTP.tooLarge);
    expect(over.json()).toMatchObject({ code: "BLOG_IMAGE_TOO_LARGE" });

    const threeMb = await upload(admin, pngOfLength(THREE_MB), "image/png");
    expect(threeMb.statusCode).toBe(HTTP.tooLarge);
    expect(threeMb.json()).toMatchObject({ code: "BLOG_IMAGE_TOO_LARGE" });
  });

  it("refuses PNG bytes declared as JPEG, a GIF and an unsupported content type", async () => {
    const admin = await signedIn("img2", true);
    const mismatch = await upload(admin, pngOfLength(SMALL_IMAGE_BYTES), "image/jpeg");
    expect(mismatch.statusCode).toBe(HTTP.unsupported);
    expect(mismatch.json()).toMatchObject({ code: "BLOG_IMAGE_TYPE" });

    const gif = await upload(admin, Buffer.from("GIF89a-not-allowed"), "image/png");
    expect(gif.statusCode).toBe(HTTP.unsupported);
    expect(gif.json()).toMatchObject({ code: "BLOG_IMAGE_TYPE" });

    const declaredGif = await upload(admin, Buffer.from("GIF89a-not-allowed"), "image/gif");
    expect(declaredGif.statusCode).toBe(HTTP.unsupported);
    expect(declaredGif.json()).toMatchObject({ code: "BLOG_IMAGE_TYPE" });
  });

  it("a cover must be an uploaded image", async () => {
    const admin = await signedIn("img3", true);
    const res = await call(POSTS, admin, {
      method: "POST",
      body: draft("wbad-cover", { coverImageId: "7d1f0b2e-1111-4a4a-9a9a-000000000001" }),
    });
    expect(res.statusCode).toBe(HTTP.unprocessable);
    expect(res.json()).toMatchObject({ code: "BLOG_IMAGE_NOT_FOUND" });
  });
});
