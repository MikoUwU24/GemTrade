import type { BlogAuthor, BlogViewerState } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

import { ProblemError } from "../../problem.js";
import { findPublishedPost, publishedFilter, type BlogPostWithAuthor } from "../queries.js";

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

export interface PostViewer {
  readonly slug: string;
  readonly userId: string;
  readonly now: Date;
}

/** Official posts take no likes, comments or reports (BR-155), so for these routes they do not exist. */
export async function requireCommunityPost(db: Kysely<DB>, slug: string, now: Date): Promise<BlogPostWithAuthor> {
  const post = await findPublishedPost(db, slug, now);
  if (post?.kind !== "community") {
    throw new ProblemError(HTTP_NOT_FOUND, "BLOG_POST_NOT_FOUND", `No published community post ${slug}.`);
  }
  return post;
}

export async function viewerState(db: Kysely<DB>, { slug, userId, now }: PostViewer): Promise<BlogViewerState> {
  const post = await requireCommunityPost(db, slug, now);
  const like = await db.selectFrom("blog_likes").select("post_id").where("post_id", "=", post.id).where("user_id", "=", userId).executeTakeFirst();
  return { liked: like !== undefined, isAuthor: post.author_id === userId, likeCount: Number(post.like_count) };
}

export async function likePost(db: Kysely<DB>, viewer: PostViewer): Promise<BlogViewerState> {
  const post = await requireCommunityPost(db, viewer.slug, viewer.now);
  if (post.author_id === viewer.userId) {
    throw new ProblemError(HTTP_CONFLICT, "BLOG_OWN_CONTENT", "Authors cannot like their own post.");
  }
  await db
    .insertInto("blog_likes")
    .values({ post_id: post.id, user_id: viewer.userId, created_at: viewer.now })
    .onConflict((oc) => oc.columns(["post_id", "user_id"]).doNothing())
    .execute();
  return viewerState(db, viewer);
}

export async function unlikePost(db: Kysely<DB>, viewer: PostViewer): Promise<BlogViewerState> {
  const post = await requireCommunityPost(db, viewer.slug, viewer.now);
  await db.deleteFrom("blog_likes").where("post_id", "=", post.id).where("user_id", "=", viewer.userId).execute();
  return viewerState(db, viewer);
}

/** BR-208: the nickname and the number of public posts, nothing else about the account. */
export async function findAuthor(db: Kysely<DB>, publicId: string, now: Date): Promise<BlogAuthor> {
  const author = await db
    .selectFrom("blog_posts")
    .leftJoin("users", "users.id", "blog_posts.author_id")
    .innerJoin("blog_authors", "blog_authors.user_id", "blog_posts.author_id")
    .select((eb) => ["users.nickname", eb.fn.countAll<string>().as("post_count")])
    .where((eb) => publishedFilter(eb, now))
    .where("blog_posts.kind", "=", "community")
    .where("blog_authors.public_id", "=", publicId)
    .groupBy("users.nickname")
    .executeTakeFirst();
  if (author === undefined || author.nickname === null) {
    throw new ProblemError(HTTP_NOT_FOUND, "BLOG_AUTHOR_NOT_FOUND", `No author ${publicId} with published posts.`);
  }
  return { publicId, displayName: author.nickname, postCount: Number(author.post_count) };
}
