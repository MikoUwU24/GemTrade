import { closeDb, createDb } from "@gemtrade/db";
import { createVerifiedTestUser, deleteTestUsers } from "@gemtrade/trading-store";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { TEST_DATABASE_URL } from "../matcher/test-support.js";
import { purgeBlogOfDeletedUsers, purgeUnusedBlogImages } from "./purge-blog.js";

const DOMAIN = "wk-purge-blog.example";
const CUTOFF = new Date("2030-10-13T17:00:00.000Z");
const SECOND_MS = 1_000;
const BOTH_COMMENTS = 2;
const BEFORE = new Date(CUTOFF.getTime() - SECOND_MS);
const AFTER = new Date(CUTOFF.getTime() + SECOND_MS);
const IMAGE_BYTES = 4;
const db = createDb(TEST_DATABASE_URL);

async function user(name: string, deletedAt: Date | null): Promise<string> {
  const id = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  await db.updateTable("users").set({ deleted_at: deletedAt }).where("id", "=", id).execute();
  return id;
}

async function post(slug: string, values: { authorId: string; kind?: string; deletedAt?: Date; cover?: string; body?: string }): Promise<string> {
  const row = await db
    .insertInto("blog_posts")
    .values({
      slug: `wkpb-${slug}`,
      title: slug,
      summary: "",
      body_md: values.body ?? "x",
      category: "knowledge",
      kind: values.kind ?? "community",
      status: "draft",
      author_id: values.authorId,
      deleted_at: values.deletedAt ?? null,
      cover_image_id: values.cover ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function image(name: string, createdAt: Date): Promise<string> {
  const row = await db
    .insertInto("blog_images")
    .values({ sha256: `wkpb-${name}`, mime: "image/png", size_bytes: IMAGE_BYTES, bytes: Buffer.alloc(IMAGE_BYTES), created_at: createdAt })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function wipe(): Promise<void> {
  await db.deleteFrom("blog_posts").where("slug", "like", "wkpb-%").execute();
  await db.deleteFrom("blog_images").where("sha256", "like", "wkpb-%").execute();
  await deleteTestUsers(db, DOMAIN);
}

beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await closeDb(db);
});

describe("blog purge (BR-214)", () => {
  it("drops the posts and comment text of purged accounts and keeps everyone else's", async () => {
    const gone = await user("gone", BEFORE);
    const leaving = await user("leaving", AFTER);
    const active = await user("active", null);
    await post("gone", { authorId: gone });
    await post("gone-official", { authorId: gone, kind: "official" });
    await post("leaving", { authorId: leaving });
    const kept = await post("kept", { authorId: active });
    await post("binned", { authorId: active, deletedAt: BEFORE });
    await post("binned-late", { authorId: active, deletedAt: AFTER });
    const insert = async (userId: string) =>
      db.insertInto("blog_comments").values({ post_id: kept, user_id: userId, body: "riêng tư", created_at: BEFORE }).execute();
    await insert(gone);
    await insert(active);

    await db.transaction().execute(async (trx) => purgeBlogOfDeletedUsers(trx, CUTOFF));

    const slugs = await db.selectFrom("blog_posts").select("slug").where("slug", "like", "wkpb-%").orderBy("slug").execute();
    expect(slugs.map((row) => row.slug)).toEqual(["wkpb-binned-late", "wkpb-gone-official", "wkpb-kept", "wkpb-leaving"]);
    const left = await db.selectFrom("blog_comments").select(["user_id", "body"]).where("post_id", "=", kept).execute();
    expect(left).toHaveLength(BOTH_COMMENTS);
    expect(left).toEqual(expect.arrayContaining([{ user_id: gone, body: "" }, { user_id: active, body: "riêng tư" }]));
  });

  it("drops only old images that no post uses", async () => {
    const active = await user("painter", null);
    const cover = await image("cover", BEFORE);
    const inline = await image("inline", BEFORE);
    await image("unused", BEFORE);
    await image("fresh", AFTER);
    await post("with-images", { authorId: active, cover, body: `![a](/api/v1/blog/images/${inline})` });

    await db.transaction().execute(async (trx) => purgeUnusedBlogImages(trx, CUTOFF));

    const left = await db.selectFrom("blog_images").select("sha256").where("sha256", "like", "wkpb-%").orderBy("sha256").execute();
    expect(left.map((row) => row.sha256)).toEqual(["wkpb-cover", "wkpb-fresh", "wkpb-inline"]);
  });
});
