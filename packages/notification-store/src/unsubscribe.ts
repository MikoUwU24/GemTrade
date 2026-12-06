import { createHmac, timingSafeEqual } from "node:crypto";

import { type NotificationCategory, notificationCategorySchema } from "@gemtrade/contracts";

export interface UnsubscribePayload {
  readonly userId: string;
  readonly category: NotificationCategory;
}

const TOKEN_PARTS = 2;
const PAYLOAD_PARTS = 2;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function computeSignature(secret: string, payloadPart: string): string {
  return createHmac("sha256", secret).update(payloadPart).digest("base64url");
}

function constantTimeEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}

/** Signs an HMAC-SHA256 unsubscribe token for (userId, category). */
export function signUnsubscribe(secret: string, payload: UnsubscribePayload): string {
  if (secret.length === 0) {
    throw new Error("NOTIFY_LINK_SECRET must not be empty when signing unsubscribe tokens.");
  }
  const encodedPayload = Buffer.from(`${payload.userId}:${payload.category}`, "utf8").toString(
    "base64url",
  );
  const signature = computeSignature(secret, encodedPayload);
  return `${encodedPayload}.${signature}`;
}

/** Verifies an HMAC-SHA256 unsubscribe token; returns null on any tampering or format error. */
export function verifyUnsubscribe(secret: string, token: string): UnsubscribePayload | null {
  if (secret.length === 0 || token.length === 0) return null;

  const parts = token.split(".");
  if (parts.length !== TOKEN_PARTS) return null;
  const [payloadPart, sigPart] = parts;
  if (payloadPart === undefined || sigPart === undefined || payloadPart === "" || sigPart === "") {
    return null;
  }

  const expectedSig = computeSignature(secret, payloadPart);
  if (!constantTimeEquals(sigPart, expectedSig)) return null;

  const decoded = Buffer.from(payloadPart, "base64url").toString("utf8");
  const fields = decoded.split(":");
  if (fields.length !== PAYLOAD_PARTS) return null;

  const rawUserId = fields[0];
  const parsedCategory = notificationCategorySchema.safeParse(fields[1]);
  if (rawUserId === undefined || !UUID_PATTERN.test(rawUserId) || !parsedCategory.success) {
    return null;
  }

  return { userId: rawUserId, category: parsedCategory.data };
}
