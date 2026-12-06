import { randomUUID } from "node:crypto";

import type { NotificationChannel } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { createTelegramLink, insertNotification } from "@gemtrade/notification-store";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { silentLog, TEST_DATABASE_URL } from "../matcher/test-support.js";
import { type ChannelSender, sendDue } from "./send.js";
import {
  createTelegramChannelSender,
  handleTelegramStart,
  handleTelegramStop,
  type TelegramSendMessage,
} from "./telegram.js";

const EMAIL_DOMAIN = "@wk-notifier-telegram-test.example";
const APP_ORIGIN = "https://gemtrade.local";
const TEST_LINK_SECRET = "test-notify-link-secret-32-chars-minimum";
const BASE_NOW = new Date("2030-01-09T03:00:00.000Z");

const MS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const MS_PER_MINUTE = SECONDS_PER_MINUTE * MS_PER_SECOND;
const EXPIRED_OFFSET_MINUTES = 11;
const EXPIRED_OFFSET_MS = EXPIRED_OFFSET_MINUTES * MS_PER_MINUTE;
const VALID_OFFSET_MINUTES = 5;
const VALID_OFFSET_MS = VALID_OFFSET_MINUTES * MS_PER_MINUTE;

const CHAT_ID_PRIMARY = 900_001_001;
const CHAT_ID_SECONDARY = 900_001_002;
const HTTP_FORBIDDEN = 403;
const HTTP_INTERNAL_ERROR = 500;
const BATCH_SIZE = 50;
const UUID_PREFIX_LEN = 8;
const ONE_COUNT = 1;

const db = createDb(TEST_DATABASE_URL);

async function cleanupTestUsers(database: Kysely<DB>): Promise<void> {
  await database.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
}

async function createTestUser(name: string): Promise<{ readonly id: string; readonly email: string }> {
  const unique = `${name}-${randomUUID().slice(0, UUID_PREFIX_LEN)}`;
  const email = `${unique}${EMAIL_DOMAIN}`;
  const row = await db
    .insertInto("users")
    .values({
      email,
      password_hash: "test-hash",
      nickname: unique,
      email_verified_at: BASE_NOW,
      terms_accepted_at: BASE_NOW,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: row.id, email };
}

async function seedPendingTelegramDelivery(userId: string): Promise<string> {
  const inserted = await db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId,
      type: "alert_fired",
      payload: { symbol: "FPT", condition: "Giá >= 130.000" },
      createdAt: BASE_NOW,
    }),
  );
  if (inserted === null) throw new Error("Expected notification insert to succeed.");

  const row = await db
    .insertInto("notification_deliveries")
    .values({
      notification_id: inserted.id,
      channel: "telegram",
      status: "pending",
      scheduled_at: BASE_NOW,
      created_at: BASE_NOW,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function linkUserChat(name: string): Promise<{ readonly userId: string; readonly deliveryId: string }> {
  const user = await createTestUser(name);
  const link = await createTelegramLink(db, { userId: user.id, now: BASE_NOW });
  await handleTelegramStart(db, { chatId: CHAT_ID_PRIMARY, code: link.code, now: BASE_NOW });
  const deliveryId = await seedPendingTelegramDelivery(user.id);
  return { userId: user.id, deliveryId };
}

async function dispatchWithFakeTelegram(sendMessage: TelegramSendMessage): Promise<number> {
  const telegramSender = createTelegramChannelSender({ db, sendMessage });
  const senders = new Map<NotificationChannel, ChannelSender>([["telegram", telegramSender]]);
  return sendDue(
    {
      db,
      now: () => BASE_NOW,
      log: silentLog,
      senders,
      appOrigin: APP_ORIGIN,
      notifyLinkSecret: TEST_LINK_SECRET,
    },
    { batchSize: BATCH_SIZE },
  );
}

function createTelegramApiError(errorCode: number, description: string): Error & { readonly error_code: number } {
  const error = new Error(description) as Error & { error_code: number };
  error.error_code = errorCode;
  return error;
}

beforeAll(async () => {
  await cleanupTestUsers(db);
});

beforeEach(async () => {
  await cleanupTestUsers(db);
});

afterAll(async () => {
  await cleanupTestUsers(db);
  await closeDb(db);
});

describe("handleTelegramStart one-time link", () => {
  it("links a chat with a valid one-time code and rejects reuse on the second attempt", async () => {
    const user = await createTestUser("link-reuse");
    const link = await createTelegramLink(db, { userId: user.id, now: BASE_NOW });
    const withinWindow = new Date(BASE_NOW.getTime() + VALID_OFFSET_MS);

    const first = await handleTelegramStart(db, {
      chatId: CHAT_ID_PRIMARY,
      code: link.code,
      now: withinWindow,
    });
    expect(first.linked).toBe(true);

    const second = await handleTelegramStart(db, {
      chatId: CHAT_ID_SECONDARY,
      code: link.code,
      now: withinWindow,
    });
    expect(second.linked).toBe(false);

    const chatRow = await db
      .selectFrom("telegram_chats")
      .select(["user_id", "chat_id"])
      .where("user_id", "=", user.id)
      .executeTakeFirst();
    expect(chatRow).toEqual({ user_id: user.id, chat_id: CHAT_ID_PRIMARY });
  });
});

describe("handleTelegramStart private-chat guard (R13)", () => {
  it("rejects non-private chats without consuming the link code (R13)", async () => {
    const user = await createTestUser("link-group");
    const link = await createTelegramLink(db, { userId: user.id, now: BASE_NOW });

    const groupAttempt = await handleTelegramStart(db, {
      chatId: CHAT_ID_SECONDARY,
      code: link.code,
      chatType: "group",
      now: BASE_NOW,
    });
    expect(groupAttempt.linked).toBe(false);
    expect(groupAttempt.reply).toMatch(/riêng|trực tiếp/i);

    const afterGroup = await db
      .selectFrom("telegram_chats")
      .select("chat_id")
      .where("user_id", "=", user.id)
      .executeTakeFirst();
    expect(afterGroup).toBeUndefined();

    const privateAttempt = await handleTelegramStart(db, {
      chatId: CHAT_ID_PRIMARY,
      code: link.code,
      chatType: "private",
      now: BASE_NOW,
    });
    expect(privateAttempt.linked).toBe(true);
  });
});

describe("handleTelegramStart expiry & handleTelegramStop", () => {
  it("rejects an expired link code (> 10 minutes) without modifying telegram_chats", async () => {
    const user = await createTestUser("link-expired");
    const link = await createTelegramLink(db, { userId: user.id, now: BASE_NOW });
    const afterExpiry = new Date(BASE_NOW.getTime() + EXPIRED_OFFSET_MS);

    const result = await handleTelegramStart(db, {
      chatId: CHAT_ID_PRIMARY,
      code: link.code,
      now: afterExpiry,
    });
    expect(result.linked).toBe(false);

    const chatRow = await db
      .selectFrom("telegram_chats")
      .select("chat_id")
      .where("user_id", "=", user.id)
      .executeTakeFirst();
    expect(chatRow).toBeUndefined();
  });

  it("unlinks the chat on /stop", async () => {
    const user = await createTestUser("stop-unlink");
    const link = await createTelegramLink(db, { userId: user.id, now: BASE_NOW });
    await handleTelegramStart(db, { chatId: CHAT_ID_PRIMARY, code: link.code, now: BASE_NOW });

    const stopped = await handleTelegramStop(db, { chatId: CHAT_ID_PRIMARY });
    expect(stopped.unlinked).toBe(true);

    const chatRow = await db
      .selectFrom("telegram_chats")
      .select("chat_id")
      .where("user_id", "=", user.id)
      .executeTakeFirst();
    expect(chatRow).toBeUndefined();
  });
});

describe("createTelegramChannelSender delivery", () => {
  it("delivers notification text to the user's linked Telegram chat", async () => {
    const { deliveryId } = await linkUserChat("deliver-ok");
    const sent: Array<{ readonly chatId: number; readonly text: string }> = [];

    const claimed = await dispatchWithFakeTelegram(async (chatId, text) => {
      sent.push({ chatId, text });
    });

    expect(claimed).toBe(ONE_COUNT);
    expect(sent).toHaveLength(ONE_COUNT);
    expect(sent[0]?.chatId).toBe(CHAT_ID_PRIMARY);
    expect(sent[0]?.text).toContain("FPT");

    const row = await db
      .selectFrom("notification_deliveries")
      .select(["status", "sent_at"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("sent");
    expect(row.sent_at).not.toBeNull();
  });
});

describe("createTelegramChannelSender error handling (Ruling 6)", () => {
  it("marks delivery dead and deletes telegram_chats row on 403 bot-was-blocked", async () => {
    const { userId, deliveryId } = await linkUserChat("deliver-403");

    await dispatchWithFakeTelegram(async () => {
      throw createTelegramApiError(HTTP_FORBIDDEN, "Forbidden: bot was blocked by the user");
    });

    const delivery = await db
      .selectFrom("notification_deliveries")
      .select(["status", "error"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("dead");
    expect(delivery.error).toContain("bot was blocked");

    const chatRow = await db
      .selectFrom("telegram_chats")
      .select("chat_id")
      .where("user_id", "=", userId)
      .executeTakeFirst();
    expect(chatRow).toBeUndefined();
  });

  it("retries transient Telegram errors without unlinking the chat", async () => {
    const { userId, deliveryId } = await linkUserChat("deliver-500");

    await dispatchWithFakeTelegram(async () => {
      throw createTelegramApiError(HTTP_INTERNAL_ERROR, "Internal Server Error");
    });

    const delivery = await db
      .selectFrom("notification_deliveries")
      .select(["status", "attempts"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("pending");
    expect(delivery.attempts).toBe(ONE_COUNT);

    const chatRow = await db
      .selectFrom("telegram_chats")
      .select("chat_id")
      .where("user_id", "=", userId)
      .executeTakeFirst();
    expect(chatRow?.chat_id).toBe(CHAT_ID_PRIMARY);
  });
});

async function seedQuietTelegramDeliveries(
  userId: string,
  quietCreated: Date,
  quietEnd: Date,
): Promise<string[]> {
  const ids: string[] = [];
  for (const symbol of ["FPT", "VCB"]) {
    const inserted = await db.transaction().execute((trx) =>
      insertNotification(trx, {
        userId,
        type: "alert_fired",
        payload: { symbol, condition: "Giá >= 100.000" },
        createdAt: quietCreated,
      }),
    );
    const delivery = await db
      .insertInto("notification_deliveries")
      .values({
        notification_id: inserted?.id ?? "",
        channel: "telegram",
        status: "pending",
        scheduled_at: quietEnd,
        created_at: quietCreated,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    ids.push(delivery.id);
  }
  return ids;
}

describe("createTelegramChannelSender quiet-hours digest (Ruling 3)", () => {
  it("coalesces multiple quiet-deferred Telegram deliveries into one digest at quiet end", async () => {
    const user = await createTestUser("tg-quiet-digest");
    await db
      .insertInto("telegram_chats")
      .values({ user_id: user.id, chat_id: CHAT_ID_SECONDARY, linked_at: BASE_NOW })
      .execute();

    const quietCreated = new Date("2030-01-07T15:30:00.000Z"); // 22:30 VN
    const quietEnd = new Date("2030-01-08T00:00:00.000Z"); // 07:00 VN
    const deliveryIds = await seedQuietTelegramDeliveries(user.id, quietCreated, quietEnd);

    const sent: Array<{ readonly chatId: number; readonly text: string }> = [];
    const sender = createTelegramChannelSender({
      db,
      sendMessage: async (chatId, text) => {
        sent.push({ chatId, text });
      },
    });
    const processed = await sendDue(
      {
        db,
        senders: new Map([[sender.channel, sender]]),
        now: () => quietEnd,
        log: silentLog,
        appOrigin: APP_ORIGIN,
        notifyLinkSecret: TEST_LINK_SECRET,
      },
      { batchSize: BATCH_SIZE },
    );

    expect(processed).toBe(deliveryIds.length);
    expect(sent).toHaveLength(ONE_COUNT);
    expect(sent[0]?.text).toContain("2 thông báo mới");

    const rows = await db
      .selectFrom("notification_deliveries")
      .select(["status", "digest_id"])
      .where("id", "in", deliveryIds)
      .execute();
    expect(rows.every((row) => row.status === "sent" && row.digest_id !== null)).toBe(true);
    expect(rows[0]?.digest_id).toBe(rows[1]?.digest_id);
  });
});
