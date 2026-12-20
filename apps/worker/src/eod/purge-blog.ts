import type { DB } from "@gemtrade/db";
import { sql, type Transaction } from "kysely";

/**
 * BR-214, before the accounts go: their posts are deleted, their comments lose the text but keep the
 * row that may hold other people's replies. Also drops posts their authors deleted before `cutoff`.
 */
export async function purgeBlogOfDeletedUsers(trx: Transaction<DB>, cutoff: Date): Promise<number> {
  const purgedUserIds = trx.selectFrom("users").select("id").where("deleted_at", "<=", cutoff);
  await trx
    .updateTable("blog_comments")
    .set({ body: "", deleted_at: sql<Date>`coalesce(deleted_at, ${cutoff})` })
    .where("user_id", "in", purgedUserIds)
    .execute();
  const deleted = await trx
    .deleteFrom("blog_posts")
    .where("kind", "=", "community")
    .where((eb) => eb.or([eb("author_id", "in", purgedUserIds), eb("deleted_at", "<=", cutoff)]))
    .executeTakeFirst();
  return Number(deleted.numDeletedRows);
}

/** Images uploaded before `cutoff` that no post, official or community, uses as a cover or in its body. */
export async function purgeUnusedBlogImages(trx: Transaction<DB>, cutoff: Date): Promise<number> {
  const deleted = await trx
    .deleteFrom("blog_images")
    .where("created_at", "<=", cutoff)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("blog_posts")
            .select("blog_posts.id")
            .where(sql<boolean>`blog_posts.cover_image_id = blog_images.id OR strpos(blog_posts.body_md, blog_images.id::text) > 0`),
        ),
      ),
    )
    .executeTakeFirst();
  return Number(deleted.numDeletedRows);
}
