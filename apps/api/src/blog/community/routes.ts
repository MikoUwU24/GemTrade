import {
  blogAuthorBlockSchema,
  blogAuthorSchema,
  blogCommentCreateSchema,
  blogCommentListSchema,
  blogCommentUpdateSchema,
  blogModerationSchema,
  blogReportCreateSchema,
  blogReportedListSchema,
  blogSlugSchema,
  blogViewerStateSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAdmin, requireAuth, requireVerifiedUser } from "../../auth/session.js";
import { createComment, deleteComment, editComment, listComments } from "./comments.js";
import { blockAuthor, moderateContent, reportContent, unblockAuthor } from "./moderation.js";
import { publishBlogNotices } from "./notify.js";
import { findAuthor, likePost, unlikePost, viewerState } from "./reactions.js";
import { listReported } from "./report-queue.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const CURSOR_MAX = 200;
const PUBLIC_CACHE = "public, max-age=60";
const PRIVATE_CACHE = "private, no-store";
const LIKE_URL = "/blog/posts/:slug/like";
const COMMENTS_URL = "/blog/posts/:slug/comments";
const COMMENT_URL = "/blog/comments/:id";
const BLOCK_URL = "/admin/blog/authors/:publicId/block";
const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  404: problemSchema,
  409: problemSchema,
  429: problemSchema,
};
const NO_CONTENT = { [HTTP_NO_CONTENT]: z.null(), ...PROBLEMS };
const slugParams = z.object({ slug: blogSlugSchema });
const idParams = z.object({ id: z.uuid() });
const authorParams = z.object({ publicId: z.uuid() });

export interface CommunityRoutesOptions {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly clock: () => Date;
}

function registerPublicReads(app: FastifyInstance, { db, clock }: CommunityRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    "/blog/authors/:publicId",
    { schema: { params: authorParams, response: { [HTTP_OK]: blogAuthorSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const author = await findAuthor(db, request.params.publicId, clock());
      return reply.header("Cache-Control", PUBLIC_CACHE).send(author);
    },
  );
  const querystring = z.object({ cursor: z.string().max(CURSOR_MAX).optional() });
  typed.get(
    COMMENTS_URL,
    { schema: { params: slugParams, querystring, response: { [HTTP_OK]: blogCommentListSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const userId = request.auth?.userId ?? null;
      const comments = await listComments(db, { slug: request.params.slug, cursor: request.query.cursor, userId, now: clock() });
      // Never cached: the list depends on the viewer, and writers must see their own comment at once.
      return reply.header("Cache-Control", PRIVATE_CACHE).send(comments);
    },
  );
}

function registerReactions(app: FastifyInstance, { db, redis, clock }: CommunityRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const schema = { params: slugParams, response: { [HTTP_OK]: blogViewerStateSchema, ...PROBLEMS } };
  typed.get("/blog/posts/:slug/me", { schema }, async (request) =>
    viewerState(db, { slug: request.params.slug, userId: requireAuth(request).userId, now: clock() }),
  );
  typed.put(LIKE_URL, { schema }, async (request) =>
    likePost(db, { slug: request.params.slug, userId: requireAuth(request).userId, now: clock() }),
  );
  typed.delete(LIKE_URL, { schema }, async (request) =>
    unlikePost(db, { slug: request.params.slug, userId: requireAuth(request).userId, now: clock() }),
  );
  typed.post("/blog/reports", { schema: { body: blogReportCreateSchema, response: NO_CONTENT } }, async (request, reply) => {
    const notice = await reportContent(db, { reporterId: requireAuth(request).userId, report: request.body, now: clock() });
    await publishBlogNotices({ redis, log: request.log }, [notice]);
    return reply.status(HTTP_NO_CONTENT).send(null);
  });
}

function registerCommentWrites(app: FastifyInstance, { db, redis, clock }: CommunityRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    COMMENTS_URL,
    { schema: { params: slugParams, body: blogCommentCreateSchema, response: { [HTTP_CREATED]: z.object({ id: z.uuid() }), ...PROBLEMS } } },
    async (request, reply) => {
      const input = { slug: request.params.slug, userId: requireAuth(request).userId, ...request.body, now: clock() };
      const { id, notices } = await createComment(db, input);
      await publishBlogNotices({ redis, log: request.log }, notices);
      return reply.status(HTTP_CREATED).send({ id });
    },
  );
  typed.patch(COMMENT_URL, { schema: { params: idParams, body: blogCommentUpdateSchema, response: NO_CONTENT } }, async (request, reply) => {
    await editComment(db, { id: request.params.id, userId: requireAuth(request).userId, body: request.body.body, now: clock() });
    return reply.status(HTTP_NO_CONTENT).send(null);
  });
  typed.delete(COMMENT_URL, { schema: { params: idParams, response: NO_CONTENT } }, async (request, reply) => {
    await deleteComment(db, { id: request.params.id, userId: requireAuth(request).userId, now: clock() });
    return reply.status(HTTP_NO_CONTENT).send(null);
  });
}

/** Community interactions: author page, likes (BR-209), comments (BR-210) and reports (BR-211). */
export async function communityRoutes(app: FastifyInstance, options: CommunityRoutesOptions): Promise<void> {
  registerPublicReads(app, options);
  await app.register(async (signedIn) => {
    signedIn.addHook("onRequest", requireVerifiedUser);
    signedIn.addHook("onRequest", async (_request, reply) => {
      reply.header("Cache-Control", PRIVATE_CACHE);
    });
    registerReactions(signedIn, options);
    registerCommentWrites(signedIn, options);
  });
}

/** BR-212: the admin queue, decisions on content, and the writer block. */
export async function adminCommunityRoutes(app: FastifyInstance, { db, redis, clock }: CommunityRoutesOptions): Promise<void> {
  app.addHook("onRequest", requireAdmin);
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get("/admin/blog/reports", { schema: { response: { [HTTP_OK]: blogReportedListSchema, ...PROBLEMS } } }, async () => listReported(db));
  typed.post("/admin/blog/moderation", { schema: { body: blogModerationSchema, response: NO_CONTENT } }, async (request, reply) => {
    const notice = await moderateContent(db, { decision: request.body, now: clock() });
    await publishBlogNotices({ redis, log: request.log }, [notice]);
    return reply.status(HTTP_NO_CONTENT).send(null);
  });
  typed.put(BLOCK_URL, { schema: { params: authorParams, body: blogAuthorBlockSchema, response: NO_CONTENT } }, async (request, reply) => {
    await blockAuthor(db, { publicId: request.params.publicId, reason: request.body.reason, adminId: requireAuth(request).userId, now: clock() });
    return reply.status(HTTP_NO_CONTENT).send(null);
  });
  typed.delete(BLOCK_URL, { schema: { params: authorParams, response: NO_CONTENT } }, async (request, reply) => {
    await unblockAuthor(db, request.params.publicId);
    return reply.status(HTTP_NO_CONTENT).send(null);
  });
}
