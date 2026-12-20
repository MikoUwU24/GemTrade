import { createHash } from "node:crypto";

import type { BlogImageMime } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

const JPEG_SIGNATURE = Buffer.from("ffd8ff", "hex");
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const RIFF_TAG = Buffer.from("RIFF", "latin1");
const WEBP_TAG = Buffer.from("WEBP", "latin1");
const WEBP_TAG_OFFSET = 8;

function hasAt(bytes: Uint8Array, signature: Uint8Array, offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

/** BR-157: the type comes from the magic bytes, never from the declared Content-Type. */
export function detectImageMime(bytes: Uint8Array): BlogImageMime | null {
  if (hasAt(bytes, JPEG_SIGNATURE)) return "image/jpeg";
  if (hasAt(bytes, PNG_SIGNATURE)) return "image/png";
  if (hasAt(bytes, RIFF_TAG) && hasAt(bytes, WEBP_TAG, WEBP_TAG_OFFSET)) return "image/webp";
  return null;
}

export function blogImageUrl(id: string): string {
  return `/api/v1/blog/images/${id}`;
}

/** Idempotent by content: the same bytes return the id stored first (created: false). */
export async function storeImage(
  db: Kysely<DB>,
  input: { readonly bytes: Buffer; readonly mime: BlogImageMime; readonly uploadedBy: string; readonly createdAt: Date },
): Promise<{ readonly id: string; readonly created: boolean }> {
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const inserted = await db
    .insertInto("blog_images")
    .values({ sha256, mime: input.mime, size_bytes: input.bytes.length, bytes: input.bytes, uploaded_by: input.uploadedBy, created_at: input.createdAt })
    .onConflict((oc) => oc.column("sha256").doNothing())
    .returning("id")
    .executeTakeFirst();
  if (inserted !== undefined) return { id: inserted.id, created: true };
  const existing = await db.selectFrom("blog_images").select("id").where("sha256", "=", sha256).executeTakeFirstOrThrow();
  return { id: existing.id, created: false };
}
