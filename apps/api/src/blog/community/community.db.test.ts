import {
  BLOG_MARKET_VIEW_DISCLAIMER,
  type BlogCommentList,
  type BlogListResponse,
  type BlogPostPublic,
  type BlogReportedList,
  type MyBlogListResponse,
  type MyBlogPost,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createTestInstrument, createVerifiedTestUser, deleteTestInstruments, deleteTestUsers } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../../auth/test-support.js";
import { hashToken } from "../../auth/tokens.js";

const TEST_DATABASE_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const APP_ORIGIN = "http://app.test";
const DOMAIN = "api-blog-community.example";
const PREFIX = "WBCO";
const NOW = new Date("2030-03-08T03:45:00.000Z"); // 10:45 VN
const MINUTE_MS = 60_000;
const INDEX_HTML = '<html><head><title>x</title></head><body><div id="root"></div></body></html>';
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("community-image")]);

const HTTP = { ok: 200, created: 201, noContent: 204, badRequest: 400, unauthorized: 401, forbidden: 403, notFound: 404, conflict: 409, unprocessable: 422, tooMany: 429 } as const;
// Spelled out, not imported: these are the numbers of BR-207, BR-210 and BR-211.
const MY_POSTS = "/me/blog/posts";
const HALF_DAY_MS = 43_200_000;
const TWO_HOURS_MS = 7_200_000;
/** Enough parallel requests that a missing lock lets more than one through. */
const RIVALS = 8;
const IMAGE_QUOTA = 20;
const COMMENT_QUOTA = 30;
const REPORTS_TO_HIDE = 5;
const EDIT_WINDOW_MS = 900_000;
const PAST_POPULAR_WINDOW_MS = 691_200_000; // 8 days
const THREADS_PER_PAGE = 20;
const THREADS = 23;
const BOTH_NOTICES = 2;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let clock = new FakeClock(NOW);
let app: FastifyInstance;

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
interface TestUser {
  readonly id: string;
  readonly cookie: string;
}

async function call(method: Method, url: string, options: { readonly as?: TestUser; readonly body?: object } = {}) {
  return app.inject({
    method,
    url: `${API_PREFIX}${url}`,
    ...(options.body === undefined ? {} : { payload: options.body }),
    headers: { origin: APP_ORIGIN, ...(options.as === undefined ? {} : { cookie: options.as.cookie }) },
  });
}

async function user(name: string, role: "user" | "admin" = "user"): Promise<TestUser> {
  const id = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  await db.updateTable("users").set({ role }).where("id", "=", id).execute();
  const token = `tok-community-${name}`;
  await db
    .insertInto("sessions")
    .values({ user_id: id, token_hash: hashToken(token), last_seen_at: NOW, created_at: NOW, ip: "10.0.0.1" })
    .execute();
  return { id, cookie: `gt_session=${token}` };
}

const draft = (overrides: object = {}) => ({
  title: "Định giá FPT",
  summary: "Tóm tắt",
  bodyMd: "Nội dung [link](https://example.com)",
  category: "knowledge",
  symbols: [`${PREFIX}A`],
  coverImageId: null,
  ...overrides,
});

async function createDraft(author: TestUser, overrides: object = {}): Promise<MyBlogPost> {
  const response = await call("POST", MY_POSTS, { as: author, body: draft(overrides) });
  expect(response.statusCode).toBe(HTTP.created);
  return response.json<MyBlogPost>();
}

async function publish(author: TestUser, id: string) {
  return call("PATCH", `/me/blog/posts/${id}`, { as: author, body: { action: "publish" } });
}

async function published(author: TestUser, overrides: object = {}): Promise<MyBlogPost> {
  const response = await publish(author, (await createDraft(author, overrides)).id);
  expect(response.statusCode).toBe(HTTP.ok);
  return response.json<MyBlogPost>();
}

type CommentPlace = string | { readonly slug: string; readonly under: string };

async function comment(writer: TestUser, place: CommentPlace, body: string) {
  const { slug, under: parentId } = typeof place === "string" ? { slug: place, under: null } : place;
  return call("POST", `/blog/posts/${slug}/comments`, { as: writer, body: { body, parentId } });
}

async function commentId(writer: TestUser, place: CommentPlace, body: string): Promise<string> {
  const response = await comment(writer, place, body);
  expect(response.statusCode).toBe(HTTP.created);
  return response.json<{ id: string }>().id;
}

async function comments(slug: string, as?: TestUser): Promise<BlogCommentList> {
  return (await call("GET", `/blog/posts/${slug}/comments`, as === undefined ? {} : { as })).json<BlogCommentList>();
}

async function communityList(query = ""): Promise<BlogListResponse["items"]> {
  return (await call("GET", `/blog/posts?kind=community${query}`)).json<BlogListResponse>().items;
}

async function report(reporter: TestUser, target: "post" | "comment", id: string) {
  return call("POST", "/blog/reports", { as: reporter, body: { target, id, reason: "spam" } });
}

async function noticesOf(userId: string): Promise<{ type: string; payload: unknown }[]> {
  return db.selectFrom("notifications").select(["type", "payload"]).where("user_id", "=", userId).orderBy("created_at").execute();
}

async function reporters(count: number): Promise<TestUser[]> {
  return Promise.all(Array.from({ length: count }, (_unused, index) => user(`reporter${String(index)}`)));
}

/** Every public way to reach a post; each must agree on whether it is visible. */
async function publicSightings(post: MyBlogPost, authorPublicId: string): Promise<Record<string, boolean>> {
  const listed = (items: BlogListResponse["items"]) => items.some((item) => item.slug === post.slug);
  return {
    list: listed(await communityList()),
    popular: listed(await communityList("&sort=popular")),
    symbol: listed(await communityList(`&symbol=${PREFIX}A`)),
    author: listed(await communityList(`&author=${authorPublicId}`)),
    authorPage: (await call("GET", `/blog/authors/${authorPublicId}`)).statusCode === HTTP.ok,
    post: (await call("GET", `/blog/posts/${post.slug}`)).statusCode === HTTP.ok,
    comments: (await call("GET", `/blog/posts/${post.slug}/comments`)).statusCode === HTTP.ok,
    seo: (await call("GET", `/page/blog/${post.slug}`)).statusCode === HTTP.ok,
  };
}

const everywhere = (visible: boolean) => ({
  list: visible, popular: visible, symbol: visible, author: visible, authorPage: visible, post: visible, comments: visible, seo: visible,
});

async function authorPublicId(userId: string): Promise<string> {
  return (await db.selectFrom("blog_authors").select("public_id").where("user_id", "=", userId).executeTakeFirstOrThrow()).public_id;
}

async function wipe(): Promise<void> {
  const testUsers = db.selectFrom("users").select("id").where("email", "like", `%@${DOMAIN}`);
  await db.deleteFrom("blog_posts").where("author_id", "in", testUsers).execute();
  await db.deleteFrom("blog_images").where("uploaded_by", "in", testUsers).execute();
  await deleteTestUsers(db, DOMAIN);
}

beforeAll(async () => {
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: `${PREFIX}A`, exchange: "HOSE", kind: "stock" });
  app = buildApp(
    {
      db,
      redis,
      subscriber: inertSubscriber(),
      mailer: new FakeMailer(),
      clock: () => clock.now(),
      marketClock: () => clock.now(),
      appOrigin: APP_ORIGIN,
      indexHtml: INDEX_HTML,
    },
    { rateLimit: { enabled: false } },
  );
  await app.ready();
});

beforeEach(async () => {
  clock = new FakeClock(NOW);
  await wipe();
});

afterAll(async () => {
  await app.close();
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("writing community posts (BR-207, BR-208)", () => {
  it("publishes at once, apart from official posts, with the disclaimer and no account data", async () => {
    const author = await user("writer");
    const post = await published(author);
    expect(post.slug).toMatch(/^dinh-gia-fpt-[0-9a-f]{8}$/);
    expect((await communityList()).map((item) => item.slug)).toContain(post.slug);
    const official = (await call("GET", "/blog/posts")).json<BlogListResponse>();
    expect(official.items.map((item) => item.slug)).not.toContain(post.slug);

    const view = await call("GET", `/blog/posts/${post.slug}`);
    expect(view.json<BlogPostPublic>()).toMatchObject({
      kind: "community",
      category: "knowledge",
      disclaimer: BLOG_MARKET_VIEW_DISCLAIMER,
      author: { displayName: "writer", publicId: await authorPublicId(author.id) },
    });
    expect(view.json<BlogPostPublic>().html).toContain('rel="noopener noreferrer nofollow ugc"');
    expect(view.body).not.toContain(author.id);
    expect(view.body).not.toContain(DOMAIN);
  });

  it("refuses guests, unverified accounts, official categories and empty posts", async () => {
    expect((await call("POST", MY_POSTS, { body: draft() })).statusCode).toBe(HTTP.unauthorized);
    const author = await user("strict");
    expect((await call("POST", MY_POSTS, { as: author, body: draft({ category: "guide" }) })).statusCode).toBe(HTTP.badRequest);
    const empty = await createDraft(author, { bodyMd: "  " });
    expect((await publish(author, empty.id)).json()).toMatchObject({ status: HTTP.unprocessable, code: "BLOG_POST_EMPTY" });
    await db.updateTable("users").set({ email_verified_at: null }).where("id", "=", author.id).execute();
    expect((await call("GET", MY_POSTS, { as: author })).json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });

  it("gives the third slot to one of many parallel publishes, and frees it only the next Vietnam day", async () => {
    const author = await user("quota");
    const first = await published(author);
    await published(author);
    const rivals = await Promise.all(Array.from({ length: RIVALS }, () => createDraft(author)));
    const statuses = (await Promise.all(rivals.map((rival) => publish(author, rival.id)))).map((response) => response.statusCode);
    expect(statuses.filter((status) => status === HTTP.ok)).toHaveLength(1);
    expect(statuses.filter((status) => status === HTTP.tooMany)).toHaveLength(RIVALS - 1);

    // Neither deleting nor republishing gives a slot back.
    await call("DELETE", `/me/blog/posts/${first.id}`, { as: author });
    const extra = await createDraft(author);
    expect((await publish(author, extra.id)).json()).toMatchObject({ code: "BLOG_POST_LIMIT" });
    clock.advance(HALF_DAY_MS); // 22:45 VN, same day
    expect((await publish(author, extra.id)).statusCode).toBe(HTTP.tooMany);
    clock.advance(TWO_HOURS_MS); // 00:45 VN
    expect((await publish(author, extra.id)).statusCode).toBe(HTTP.ok);
  });

});

describe("owning community posts (BR-207, BR-212)", () => {
  it("keeps the link and the first date when a post is renamed, taken down and republished", async () => {
    const author = await user("renamer");
    const post = await published(author);
    clock.advance(MINUTE_MS);
    await call("PATCH", `/me/blog/posts/${post.id}`, { as: author, body: { action: "unpublish" } });
    expect((await call("GET", `/blog/posts/${post.slug}`)).statusCode).toBe(HTTP.notFound);
    const again = await call("PATCH", `/me/blog/posts/${post.id}`, { as: author, body: { title: "Tên mới", action: "publish" } });
    expect(again.json()).toMatchObject({ slug: post.slug, title: "Tên mới", publishedAt: post.publishedAt });
  });

  it("hides one user's posts from another, and community posts from the admin editor", async () => {
    const post = await published(await user("owner"));
    const stranger = await user("stranger");
    expect((await call("GET", `/me/blog/posts/${post.id}`, { as: stranger })).statusCode).toBe(HTTP.notFound);
    expect((await call("PATCH", `/me/blog/posts/${post.id}`, { as: stranger, body: { title: "x" } })).statusCode).toBe(HTTP.notFound);
    expect((await call("DELETE", `/me/blog/posts/${post.id}`, { as: stranger })).statusCode).toBe(HTTP.notFound);
    const admin = await user("editor", "admin");
    expect((await call("PATCH", `/admin/blog/posts/${post.id}`, { as: admin, body: { title: "x" } })).statusCode).toBe(HTTP.notFound);
    expect((await call("GET", "/admin/blog/posts", { as: admin })).body).not.toContain(post.slug);
  });

  it("limits images to 20 a day and shares the type check", async () => {
    const author = await user("painter");
    const send = async (bytes: Buffer, type = "image/png") =>
      app.inject({ method: "POST", url: `${API_PREFIX}/me/blog/images`, payload: bytes, headers: { origin: APP_ORIGIN, cookie: author.cookie, "content-type": type } });
    expect((await send(PNG, "image/jpeg")).json()).toMatchObject({ code: "BLOG_IMAGE_TYPE" });
    for (let index = 0; index < IMAGE_QUOTA; index += 1) {
      expect((await send(Buffer.concat([PNG, Buffer.from([index])]))).statusCode).toBe(HTTP.created);
    }
    expect((await send(Buffer.concat([PNG, Buffer.from("last")]))).json()).toMatchObject({ code: "BLOG_IMAGE_LIMIT" });
  });
});

describe("likes (BR-209)", () => {
  it("counts each reader once, never the author, and ranks by the last 7 days", async () => {
    const author = await user("liked");
    const reader = await user("reader");
    const old = await published(author, { title: "Bài cũ" });
    clock.advance(MINUTE_MS);
    const recent = await published(author, { title: "Bài mới" });
    const like = `/blog/posts/${old.slug}/like`;
    expect((await call("PUT", like, { as: author })).json()).toMatchObject({ status: HTTP.conflict, code: "BLOG_OWN_CONTENT" });
    await Promise.all([call("PUT", like, { as: reader }), call("PUT", like, { as: reader })]);
    expect((await call("GET", `/blog/posts/${old.slug}/me`, { as: reader })).json()).toEqual({ liked: true, isAuthor: false, likeCount: 1 });
    const ours = async () => (await communityList("&sort=popular")).map((item) => item.slug).filter((slug) => slug === old.slug || slug === recent.slug);
    expect(await ours()).toEqual([old.slug, recent.slug]);
    clock.advance(PAST_POPULAR_WINDOW_MS);
    expect(await ours()).toEqual([recent.slug, old.slug]);
    expect((await call("DELETE", like, { as: reader })).json()).toEqual({ liked: false, isAuthor: false, likeCount: 0 });
  });
});

describe("comments (BR-210, BR-213, BR-214)", () => {
  it("threads one level, trims plain text and shows who may edit or delete", async () => {
    const author = await user("host");
    const guest = await user("guest");
    const { slug } = await published(author);
    const root = await commentId(guest, slug, "  <b>Hay</b>  ");
    const reply = await commentId(author, { slug, under: root }, "Cảm ơn");
    expect((await comment(guest, { slug, under: reply }, "sâu hơn")).json()).toMatchObject({ code: "BLOG_COMMENT_NOT_FOUND" });
    expect((await comment(guest, slug, "   ")).statusCode).toBe(HTTP.badRequest);

    const [thread] = (await comments(slug, guest)).items;
    expect(thread).toMatchObject({ body: "<b>Hay</b>", authorName: "guest", isMine: true, canEdit: true, canDelete: true, isPostAuthor: false });
    expect(thread?.replies).toMatchObject([{ body: "Cảm ơn", isPostAuthor: true, isMine: false, canEdit: false, canDelete: false }]);
    expect((await comments(slug)).items[0]).toMatchObject({ isMine: false, canDelete: false });
    expect((await comments(slug, author)).items[0]).toMatchObject({ canEdit: false, canDelete: true });
  });

  it("allows edits for 15 minutes by the writer only", async () => {
    const author = await user("edhost");
    const guest = await user("edguest");
    const { slug } = await published(author);
    const id = await commentId(guest, slug, "một");
    const edit = async (as: TestUser) => call("PATCH", `/blog/comments/${id}`, { as, body: { body: "hai" } });
    expect((await edit(author)).statusCode).toBe(HTTP.notFound);
    clock.advance(EDIT_WINDOW_MS);
    expect((await edit(guest)).statusCode).toBe(HTTP.noContent);
    expect((await comments(slug)).items[0]).toMatchObject({ body: "hai", editedAt: clock.now().toISOString() });
    clock.advance(1);
    expect((await edit(guest)).json()).toMatchObject({ code: "BLOG_COMMENT_EDIT_EXPIRED" });
  });

  it("lets the writer and the post author delete, and keeps a placeholder only above visible replies", async () => {
    const author = await user("delhost");
    const guest = await user("delguest");
    const other = await user("delother");
    const { slug } = await published(author);
    const root = await commentId(guest, slug, "bí mật");
    const reply = await commentId(other, { slug, under: root }, "trả lời");
    expect((await call("DELETE", `/blog/comments/${root}`, { as: other })).statusCode).toBe(HTTP.notFound);
    expect((await call("DELETE", `/blog/comments/${root}`, { as: author })).statusCode).toBe(HTTP.noContent);
    const [thread] = (await comments(slug)).items;
    expect(thread).toMatchObject({ body: null, status: "deleted", authorName: null });
    expect(thread?.replies).toHaveLength(1);
    await call("DELETE", `/blog/comments/${reply}`, { as: other });
    expect((await comments(slug)).items).toEqual([]);
  });

});

describe("comment quota, paging and notices (BR-210, BR-213)", () => {
  it("stops at 30 comments a day, deleted ones included", async () => {
    const author = await user("talkhost");
    const guest = await user("talker");
    const post = await published(author);
    const rows = Array.from({ length: COMMENT_QUOTA - 1 }, () => ({ post_id: post.id, user_id: guest.id, body: "x", created_at: NOW, deleted_at: NOW }));
    await db.insertInto("blog_comments").values(rows).execute();
    const statuses = (await Promise.all(Array.from({ length: RIVALS }, () => comment(guest, post.slug, "a")))).map((response) => response.statusCode);
    expect(statuses.filter((status) => status === HTTP.created)).toHaveLength(1);
    expect(statuses.filter((status) => status === HTTP.tooMany)).toHaveLength(RIVALS - 1);
  });

  it("pages threads oldest first without gaps", async () => {
    const author = await user("pagehost");
    const post = await published(author);
    const rows = Array.from({ length: THREADS }, (_unused, index) => ({ post_id: post.id, user_id: author.id, body: `c${String(index)}`, created_at: NOW }));
    await db.insertInto("blog_comments").values(rows).execute();
    const first = await comments(post.slug);
    expect(first.items).toHaveLength(THREADS_PER_PAGE);
    const next = await call("GET", `/blog/posts/${post.slug}/comments?cursor=${encodeURIComponent(first.nextCursor ?? "")}`);
    const bodies = [...first.items, ...next.json<BlogCommentList>().items].map((item) => item.body);
    expect(new Set(bodies).size).toBe(THREADS);
    expect(next.json<BlogCommentList>().nextCursor).toBeNull();
  });

  it("notifies once per post until read, sends replies to the parent's writer, and never notifies oneself", async () => {
    const author = await user("nhost");
    const guest = await user("nguest");
    const other = await user("nother");
    const post = await published(author);
    await commentId(author, post.slug, "tự viết");
    expect(await noticesOf(author.id)).toEqual([]);
    const root = await commentId(guest, post.slug, "một");
    await commentId(other, post.slug, "hai");
    const notice = { postId: post.id, postSlug: post.slug, postTitle: post.title };
    expect(await noticesOf(author.id)).toEqual([{ type: "blog_comment", payload: notice }]);
    await commentId(author, { slug: post.slug, under: root }, "đáp");
    expect(await noticesOf(guest.id)).toEqual([{ type: "blog_reply", payload: notice }]);
    await db.updateTable("notifications").set({ read_at: NOW }).where("user_id", "=", author.id).execute();
    await commentId(other, post.slug, "ba");
    expect(await noticesOf(author.id)).toHaveLength(BOTH_NOTICES);
  });
});

describe("reports and moderation (BR-211, BR-212)", () => {
  it("hides a post everywhere at the fifth report, then restores it with the old reports settled", async () => {
    const author = await user("reported");
    const admin = await user("mod", "admin");
    const crowd = await reporters(REPORTS_TO_HIDE + 1);
    const post = await published(author);
    const publicId = await authorPublicId(author.id);
    expect((await report(author, "post", post.id)).json()).toMatchObject({ code: "BLOG_OWN_CONTENT" });
    for (const reporter of crowd.slice(0, REPORTS_TO_HIDE - 1)) expect((await report(reporter, "post", post.id)).statusCode).toBe(HTTP.noContent);
    expect((await report(crowd[0]!, "post", post.id)).json()).toMatchObject({ code: "BLOG_ALREADY_REPORTED" });
    expect(await publicSightings(post, publicId)).toEqual(everywhere(true));

    await report(crowd[REPORTS_TO_HIDE - 1]!, "post", post.id);
    expect(await publicSightings(post, publicId)).toEqual(everywhere(false));
    expect((await publish(author, post.id)).json()).toMatchObject({ code: "BLOG_POST_MODERATED" });
    const queue = (await call("GET", "/admin/blog/reports", { as: admin })).json<BlogReportedList>();
    expect(queue.items.find((item) => item.id === post.id)).toMatchObject({ target: "post", moderation: "auto_hidden", openReports: REPORTS_TO_HIDE });

    const decide = { target: "post", id: post.id, action: "restore" };
    expect((await call("POST", "/admin/blog/moderation", { as: author, body: decide })).statusCode).toBe(HTTP.forbidden);
    expect((await call("POST", "/admin/blog/moderation", { as: admin, body: decide })).statusCode).toBe(HTTP.noContent);
    await report(crowd[REPORTS_TO_HIDE]!, "post", post.id);
    expect(await publicSightings(post, publicId)).toEqual(everywhere(true));
    expect((await noticesOf(author.id)).map((notice) => (notice.payload as { outcome: string }).outcome)).toEqual(["auto_hidden", "restored"]);
  });

  it("removes with a reason the author sees, and needs that reason", async () => {
    const author = await user("removed");
    const admin = await user("remover", "admin");
    const post = await published(author);
    const target = { target: "post", id: post.id, action: "remove" };
    expect((await call("POST", "/admin/blog/moderation", { as: admin, body: target })).statusCode).toBe(HTTP.badRequest);
    await call("POST", "/admin/blog/moderation", { as: admin, body: { ...target, reason: "Khuyến nghị mua" } });
    expect((await call("GET", `/me/blog/posts/${post.id}`, { as: author })).json()).toMatchObject({ state: "removed", moderationReason: "Khuyến nghị mua" });
    expect((await call("GET", `/blog/posts/${post.slug}`)).statusCode).toBe(HTTP.notFound);
  });

});

describe("reported comments, drafts and blocked writers (BR-211, BR-212)", () => {
  it("hides a reported comment but keeps its replies", async () => {
    const author = await user("chost");
    const guest = await user("cguest");
    const crowd = await reporters(REPORTS_TO_HIDE);
    const { slug } = await published(author);
    const root = await commentId(guest, slug, "xúc phạm");
    await commentId(author, { slug, under: root }, "bình tĩnh");
    await Promise.all(crowd.map((reporter) => report(reporter, "comment", root)));
    expect((await comments(slug)).items).toMatchObject([{ body: null, status: "hidden", replies: [{ body: "bình tĩnh" }] }]);
  });

  it("does not reveal drafts through reports", async () => {
    const secret = await createDraft(await user("drafter"));
    expect((await report(await user("prober"), "post", secret.id)).statusCode).toBe(HTTP.notFound);
  });

  it("blocks writing posts and comments but still lets the writer take posts down", async () => {
    const author = await user("blocked");
    const admin = await user("blocker", "admin");
    const post = await published(author);
    const url = `/admin/blog/authors/${await authorPublicId(author.id)}/block`;
    expect((await call("PUT", url, { as: admin, body: { reason: "Spam" } })).statusCode).toBe(HTTP.noContent);
    const refused = { status: HTTP.forbidden, code: "BLOG_AUTHOR_BLOCKED" };
    expect((await call("POST", MY_POSTS, { as: author, body: draft() })).json()).toMatchObject(refused);
    expect((await call("PATCH", `/me/blog/posts/${post.id}`, { as: author, body: { title: "x" } })).json()).toMatchObject(refused);
    expect((await comment(author, post.slug, "x")).json()).toMatchObject(refused);
    expect((await call("GET", MY_POSTS, { as: author })).json<MyBlogListResponse>().blocked).toEqual({ reason: "Spam" });
    expect((await call("PATCH", `/me/blog/posts/${post.id}`, { as: author, body: { action: "unpublish" } })).statusCode).toBe(HTTP.ok);
    expect((await call("DELETE", url, { as: admin })).statusCode).toBe(HTTP.noContent);
    expect((await publish(author, post.id)).statusCode).toBe(HTTP.ok);
  });
});

describe("what does not exist for readers (BR-155, BR-214)", () => {
  it("hides posts, comments and likes as soon as an account is deleted", async () => {
    const author = await user("leaver");
    const reader = await user("stayer");
    const post = await published(author);
    const kept = await published(reader);
    await commentId(author, kept.slug, "tạm biệt");
    await call("PUT", `/blog/posts/${kept.slug}/like`, { as: author });
    const publicId = await authorPublicId(author.id);
    await db.updateTable("users").set({ deleted_at: NOW }).where("id", "=", author.id).execute();
    expect(await publicSightings(post, publicId)).toEqual(everywhere(false));
    expect((await comments(kept.slug)).items).toEqual([]);
    expect((await call("GET", `/blog/posts/${kept.slug}`)).json()).toMatchObject({ likeCount: 0, commentCount: 0 });
  });

  it("takes no likes, comments or reports on official posts", async () => {
    const reader = await user("official-reader");
    const admin = await user("official-admin", "admin");
    const row = await db
      .insertInto("blog_posts")
      .values({ slug: "wbco-official", title: "x", summary: "", body_md: "x", category: "guide", status: "scheduled", publish_at: NOW, author_id: admin.id })
      .returning("id")
      .executeTakeFirstOrThrow();
    expect((await call("PUT", "/blog/posts/wbco-official/like", { as: reader })).statusCode).toBe(HTTP.notFound);
    expect((await comment(reader, "wbco-official", "x")).statusCode).toBe(HTTP.notFound);
    expect((await report(reader, "post", row.id)).statusCode).toBe(HTTP.notFound);
  });
});
