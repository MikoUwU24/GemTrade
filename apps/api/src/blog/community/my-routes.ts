import {
  blogPreviewResponseSchema,
  myBlogListResponseSchema,
  myBlogPostCreateSchema,
  myBlogPostSchema,
  myBlogPostUpdateSchema,
  myBlogPreviewBodySchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAuth, requireVerifiedUser } from "../../auth/session.js";
import { registerImageUpload } from "../image-upload.js";
import { renderCommunityHtml } from "../render.js";
import { createMyPost, deleteMyPost, getMyPost, listMyPosts, storeCommunityImage, updateMyPost } from "./my-posts.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const CURSOR_MAX = 200;
const POSTS_URL = "/me/blog/posts";
const POST_URL = "/me/blog/posts/:id";
const PROBLEMS = {
  400: problemSchema,
  401: problemSchema,
  403: problemSchema,
  404: problemSchema,
  409: problemSchema,
  422: problemSchema,
  429: problemSchema,
};
const postParams = z.object({ id: z.uuid() });
const listQuery = z.object({ cursor: z.string().max(CURSOR_MAX).optional() });

export interface MyBlogRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function registerReads(app: FastifyInstance, { db }: MyBlogRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    POSTS_URL,
    { schema: { querystring: listQuery, response: { [HTTP_OK]: myBlogListResponseSchema, ...PROBLEMS } } },
    async (request) => listMyPosts(db, { userId: requireAuth(request).userId, cursor: request.query.cursor }),
  );
  typed.get(
    POST_URL,
    { schema: { params: postParams, response: { [HTTP_OK]: myBlogPostSchema, ...PROBLEMS } } },
    async (request) => getMyPost(db, { id: request.params.id, userId: requireAuth(request).userId }),
  );
  typed.post(
    "/me/blog/preview",
    { schema: { body: myBlogPreviewBodySchema, response: { [HTTP_OK]: blogPreviewResponseSchema, ...PROBLEMS } } },
    async (request) => ({ html: renderCommunityHtml(request.body.bodyMd) }),
  );
}

function registerWrites(app: FastifyInstance, { db, clock }: MyBlogRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    POSTS_URL,
    { schema: { body: myBlogPostCreateSchema, response: { [HTTP_CREATED]: myBlogPostSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const post = await createMyPost(db, { userId: requireAuth(request).userId, body: request.body, now: clock() });
      return reply.status(HTTP_CREATED).send(post);
    },
  );
  typed.patch(
    POST_URL,
    { schema: { params: postParams, body: myBlogPostUpdateSchema, response: { [HTTP_OK]: myBlogPostSchema, ...PROBLEMS } } },
    async (request) => updateMyPost(db, { id: request.params.id, userId: requireAuth(request).userId, body: request.body, now: clock() }),
  );
  typed.delete(
    POST_URL,
    { schema: { params: postParams, response: { [HTTP_NO_CONTENT]: z.null(), ...PROBLEMS } } },
    async (request, reply) => {
      await deleteMyPost(db, { id: request.params.id, userId: requireAuth(request).userId, now: clock() });
      return reply.status(HTTP_NO_CONTENT).send(null);
    },
  );
}

/** F-30 community writing (BR-207): only the signed-in user's own posts; anyone else's answer 404. */
export async function myBlogRoutes(app: FastifyInstance, options: MyBlogRoutesOptions): Promise<void> {
  // onRequest, not preHandler: a guest's upload is refused before its body is read.
  app.addHook("onRequest", requireVerifiedUser);
  registerReads(app, options);
  registerWrites(app, options);
  registerImageUpload(app, {
    url: "/me/blog/images",
    store: (image) => storeCommunityImage(options.db, { ...image, createdAt: options.clock() }),
  });
}
