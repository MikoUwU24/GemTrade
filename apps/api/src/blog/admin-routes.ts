import {
  BLOG_STATES,
  blogAdminListResponseSchema,
  blogPostAdminSchema,
  blogPostCreateSchema,
  blogPostUpdateSchema,
  blogPreviewBodySchema,
  blogPreviewResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAdmin, requireAuth } from "../auth/session.js";
import { createPost, deleteDraft, getAdminPost, listAdminPosts, updatePost } from "./admin-posts.js";
import { registerImageUpload } from "./image-upload.js";
import { storeImage } from "./images.js";
import { renderPostHtml } from "./render.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const PROBLEMS = { 400: problemSchema, 401: problemSchema, 403: problemSchema, 404: problemSchema, 409: problemSchema, 422: problemSchema };
const POSTS_URL = "/admin/blog/posts";
const CURSOR_MAX = 200;
const POST_URL = "/admin/blog/posts/:id";
const IMAGES_URL = "/admin/blog/images";
const postParams = z.object({ id: z.uuid() });

export interface AdminBlogRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function registerPostReadRoutes(app: FastifyInstance, { db, clock }: AdminBlogRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    POSTS_URL,
    {
      schema: {
        querystring: z.object({ state: z.enum(BLOG_STATES).optional(), cursor: z.string().max(CURSOR_MAX).optional() }),
        response: { [HTTP_OK]: blogAdminListResponseSchema, ...PROBLEMS },
      },
    },
    async (request) => listAdminPosts(db, { state: request.query.state, cursor: request.query.cursor, now: clock() }),
  );
  typed.get(
    POST_URL,
    { schema: { params: postParams, response: { [HTTP_OK]: blogPostAdminSchema, ...PROBLEMS } } },
    async (request) => getAdminPost(db, request.params.id, clock()),
  );
  typed.post(
    "/admin/blog/preview",
    { schema: { body: blogPreviewBodySchema, response: { [HTTP_OK]: blogPreviewResponseSchema, ...PROBLEMS } } },
    async (request) => ({ html: renderPostHtml(request.body.bodyMd) }),
  );
}

function registerPostWriteRoutes(app: FastifyInstance, { db, clock }: AdminBlogRoutesOptions): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post(
    POSTS_URL,
    { schema: { body: blogPostCreateSchema, response: { [HTTP_CREATED]: blogPostAdminSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const post = await createPost(db, { body: request.body, authorId: requireAuth(request).userId, now: clock() });
      return reply.status(HTTP_CREATED).send(post);
    },
  );
  typed.patch(
    POST_URL,
    { schema: { params: postParams, body: blogPostUpdateSchema, response: { [HTTP_OK]: blogPostAdminSchema, ...PROBLEMS } } },
    async (request) => updatePost(db, { id: request.params.id, body: request.body, now: clock() }),
  );
  typed.delete(
    POST_URL,
    { schema: { params: postParams, response: { [HTTP_NO_CONTENT]: z.null(), ...PROBLEMS } } },
    async (request, reply) => {
      await deleteDraft(db, request.params.id, clock());
      return reply.status(HTTP_NO_CONTENT).send(null);
    },
  );
}

/** F-30 admin: posts CRUD with read-time publishing (R5), preview (R9) and image upload (BR-157). */
export async function adminBlogRoutes(app: FastifyInstance, options: AdminBlogRoutesOptions): Promise<void> {
  // onRequest, not preValidation: a guest's 3 MB upload is refused before its body is read.
  app.addHook("onRequest", requireAdmin);
  registerPostReadRoutes(app, options);
  registerPostWriteRoutes(app, options);
  registerImageUpload(app, {
    url: IMAGES_URL,
    store: (image) => storeImage(options.db, { ...image, createdAt: options.clock() }),
  });
}
