import {
  BLOG_IMAGE_MAX_BYTES,
  BLOG_IMAGE_MIME_TYPES,
  BLOG_STATES,
  blogAdminListResponseSchema,
  blogImageResponseSchema,
  blogPostAdminSchema,
  blogPostCreateSchema,
  blogPostUpdateSchema,
  blogPreviewBodySchema,
  blogPreviewResponseSchema,
  problemSchema,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { FastifyError, FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Kysely } from "kysely";
import { z } from "zod";

import { requireAdmin, requireAuth } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { createPost, deleteDraft, getAdminPost, listAdminPosts, updatePost } from "./admin-posts.js";
import { blogImageUrl, detectImageMime, storeImage } from "./images.js";
import { renderPostHtml } from "./render.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_TOO_LARGE = 413;
const HTTP_UNSUPPORTED = 415;
const PROBLEMS = { 400: problemSchema, 401: problemSchema, 403: problemSchema, 404: problemSchema, 409: problemSchema, 422: problemSchema };
const POSTS_URL = "/admin/blog/posts";
const CURSOR_MAX = 200;
const POST_URL = "/admin/blog/posts/:id";
const IMAGES_URL = "/admin/blog/images";
const BODY_TOO_LARGE = "FST_ERR_CTP_BODY_TOO_LARGE";
const INVALID_MEDIA_TYPE = "FST_ERR_CTP_INVALID_MEDIA_TYPE";
const postParams = z.object({ id: z.uuid() });

export interface AdminBlogRoutesOptions {
  readonly db: Kysely<DB>;
  readonly clock: () => Date;
}

function imageTooLarge(): ProblemError {
  return new ProblemError(HTTP_TOO_LARGE, "BLOG_IMAGE_TOO_LARGE", `Images are limited to ${String(BLOG_IMAGE_MAX_BYTES)} bytes (2 MB).`);
}

function imageTypeRefused(): ProblemError {
  return new ProblemError(HTTP_UNSUPPORTED, "BLOG_IMAGE_TYPE", "Upload a JPEG, PNG or WebP image whose bytes match its Content-Type.");
}

function toImageProblem(error: unknown, request: FastifyRequest): unknown {
  if (request.routeOptions.url?.endsWith(IMAGES_URL) !== true) return error;
  const { code } = error as Partial<FastifyError>;
  if (code === BODY_TOO_LARGE) return imageTooLarge();
  if (code === INVALID_MEDIA_TYPE) return imageTypeRefused();
  return error;
}

function declaredMime(request: FastifyRequest): string {
  return (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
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

function registerImageUpload(app: FastifyInstance, { db }: AdminBlogRoutesOptions): void {
  // One byte past the limit so the route, not the parser, decides the exact BR-157 boundary.
  app.addContentTypeParser([...BLOG_IMAGE_MIME_TYPES], { parseAs: "buffer", bodyLimit: BLOG_IMAGE_MAX_BYTES + 1 }, (_request, body, done) => {
    done(null, body);
  });
  const imageResponses = { [HTTP_OK]: blogImageResponseSchema, [HTTP_CREATED]: blogImageResponseSchema, 413: problemSchema, 415: problemSchema };
  app.withTypeProvider<ZodTypeProvider>().post(
    IMAGES_URL,
    { schema: { response: { ...imageResponses, ...PROBLEMS } } },
    async (request, reply) => {
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes)) throw imageTypeRefused();
      if (bytes.length > BLOG_IMAGE_MAX_BYTES) throw imageTooLarge();
      const mime = detectImageMime(bytes);
      if (mime === null || mime !== declaredMime(request)) throw imageTypeRefused();
      const { id, created } = await storeImage(db, { bytes, mime, uploadedBy: requireAuth(request).userId });
      return reply.status(created ? HTTP_CREATED : HTTP_OK).send({ id, url: blogImageUrl(id) });
    },
  );
}

/** F-30 admin: posts CRUD with read-time publishing (R5), preview (R9) and image upload (BR-157). */
export async function adminBlogRoutes(app: FastifyInstance, options: AdminBlogRoutesOptions): Promise<void> {
  // onRequest, not preValidation: a guest's 3 MB upload is refused before its body is read.
  app.addHook("onRequest", requireAdmin);
  // A throwing child handler hands the error to the root handler, which renders problem+json.
  app.setErrorHandler(async (error, request) => {
    throw toImageProblem(error, request);
  });
  registerPostReadRoutes(app, options);
  registerPostWriteRoutes(app, options);
  registerImageUpload(app, options);
}
