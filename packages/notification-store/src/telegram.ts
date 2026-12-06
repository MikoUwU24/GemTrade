import { randomBytes } from "node:crypto";

import type { DB } from "@gemtrade/db";
import type { Kysely } from "kysely";

const MS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const TELEGRAM_LINK_TTL_MINUTES = 10;
const LINK_CODE_BYTES = 24;

export const TELEGRAM_LINK_TTL_MS = TELEGRAM_LINK_TTL_MINUTES * SECONDS_PER_MINUTE * MS_PER_SECOND;

export interface CreateTelegramLinkInput {
  readonly userId: string;
  readonly now?: Date;
  readonly ttlMs?: number;
}

export interface TelegramLinkResult {
  readonly code: string;
  readonly expiresAt: string;
}

/** Creates a one-time Telegram link code expiring after ttlMs (default 10 minutes). */
export async function createTelegramLink(
  db: Kysely<DB>,
  input: CreateTelegramLinkInput,
): Promise<TelegramLinkResult> {
  const now = input.now ?? new Date();
  const ttlMs = input.ttlMs ?? TELEGRAM_LINK_TTL_MS;
  const code = randomBytes(LINK_CODE_BYTES).toString("base64url");
  const expiresAt = new Date(now.getTime() + ttlMs);

  await db
    .insertInto("telegram_links")
    .values({
      code,
      user_id: input.userId,
      expires_at: expiresAt,
    })
    .execute();

  return {
    code,
    expiresAt: expiresAt.toISOString(),
  };
}

/** Unlinks the Telegram chat associated with a userId. Returns true when a row was deleted. */
export async function unlinkTelegramChat(db: Kysely<DB>, userId: string): Promise<boolean> {
  const result = await db
    .deleteFrom("telegram_chats")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

/** Unlinks the Telegram chat associated with a Telegram chatId. Returns true when a row was deleted. */
export async function unlinkTelegramChatByChatId(
  db: Kysely<DB>,
  chatId: number,
): Promise<boolean> {
  const result = await db
    .deleteFrom("telegram_chats")
    .where("chat_id", "=", chatId)
    .executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}
