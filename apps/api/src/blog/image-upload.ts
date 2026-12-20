import {
  BLOG_IMAGE_MAX_BYTES,
  BLOG_IMAGE_MIME_TYPES,
  blogImageResponseSchema,
  problemSchema,
  type BlogImageMime,
} from "@gemtrade/contracts";
import type { FastifyError, FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { requireAuth } from "../auth/session.js";
import { ProblemError } from "../problem.js";
import { blogImageUrl, detectImageMime } from "./images.js";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_TOO_LARGE = 413;
const HTTP_UNSUPPORTED = 415;
const BODY_TOO_LARGE = "FST_ERR_CTP_BODY_TOO_LARGE";
const INVALID_MEDIA_TYPE = "FST_ERR_CTP_INVALID_MEDIA_TYPE";
const PROBLEMS = { 401: problemSchema, 403: problemSchema, 413: problemSchema, 415: problemSchema, 429: problemSchema };

interface UploadedImage {
  readonly bytes: Buffer;
  readonly mime: BlogImageMime;
  readonly uploadedBy: string;
}

export interface ImageUploadOptions {
  readonly url: string;
  readonly store: (image: UploadedImage) => Promise<{ readonly id: string; readonly created: boolean }>;
}

function imageTooLarge(): ProblemError {
  return new ProblemError(HTTP_TOO_LARGE, "BLOG_IMAGE_TOO_LARGE", `Images are limited to ${String(BLOG_IMAGE_MAX_BYTES)} bytes (2 MB).`);
}

function imageTypeRefused(): ProblemError {
  return new ProblemError(HTTP_UNSUPPORTED, "BLOG_IMAGE_TYPE", "Upload a JPEG, PNG or WebP image whose bytes match its Content-Type.");
}

function toImageProblem(error: unknown, request: FastifyRequest, url: string): unknown {
  if (request.routeOptions.url?.endsWith(url) !== true) return error;
  const { code } = error as Partial<FastifyError>;
  if (code === BODY_TOO_LARGE) return imageTooLarge();
  if (code === INVALID_MEDIA_TYPE) return imageTypeRefused();
  return error;
}

function declaredMime(request: FastifyRequest): string {
  return (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * BR-157 upload route, shared by the admin and the community editor. It sets the error handler and the
 * binary parsers of `app`, so call it once inside an encapsulated plugin that already guards access.
 */
export function registerImageUpload(app: FastifyInstance, { url, store }: ImageUploadOptions): void {
  // A throwing child handler hands the error to the root handler, which renders problem+json.
  app.setErrorHandler(async (error, request) => {
    throw toImageProblem(error, request, url);
  });
  // One byte past the limit so the route, not the parser, decides the exact BR-157 boundary.
  app.addContentTypeParser([...BLOG_IMAGE_MIME_TYPES], { parseAs: "buffer", bodyLimit: BLOG_IMAGE_MAX_BYTES + 1 }, (_request, body, done) => {
    done(null, body);
  });
  app.withTypeProvider<ZodTypeProvider>().post(
    url,
    { schema: { response: { [HTTP_OK]: blogImageResponseSchema, [HTTP_CREATED]: blogImageResponseSchema, ...PROBLEMS } } },
    async (request, reply) => {
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes)) throw imageTypeRefused();
      if (bytes.length > BLOG_IMAGE_MAX_BYTES) throw imageTooLarge();
      const mime = detectImageMime(bytes);
      if (mime === null || mime !== declaredMime(request)) throw imageTypeRefused();
      const { id, created } = await store({ bytes, mime, uploadedBy: requireAuth(request).userId });
      return reply.status(created ? HTTP_CREATED : HTTP_OK).send({ id, url: blogImageUrl(id) });
    },
  );
}
