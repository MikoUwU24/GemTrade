import { randomUUID } from "node:crypto";

import type { NotificationChannel } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { insertNotification, listPushSubscriptions, savePushSubscription } from "@gemtrade/notification-store";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { silentLog, TEST_DATABASE_URL } from "../matcher/test-support.js";
import { createPushChannelSender, type PushSendFunction } from "./push.js";
import { type ChannelSender, sendDue } from "./send.js";

const EMAIL_DOMAIN = "@wk-notifier-push-test.example";
const APP_ORIGIN = "https://gemtrade.local";
const TEST_LINK_SECRET = "test-notify-link-secret-32-chars-minimum";
const BASE_NOW = new Date("2030-01-10T03:00:00.000Z");

const ENDPOINT_ONE = "https://push.example.test/sub-one";
const ENDPOINT_TWO = "https://push.example.test/sub-two";
const P256DH_ONE = "test-push-p256dh-key-one";
const AUTH_ONE = "test-push-auth-one";
const P256DH_TWO = "test-push-p256dh-key-two";
const AUTH_TWO = "test-push-auth-two";

const HTTP_NOT_FOUND = 404;
const HTTP_GONE = 410;
const HTTP_INTERNAL_ERROR = 500;
const BATCH_SIZE = 50;
const UUID_PREFIX_LEN = 8;
const ONE_COUNT = 1;
const TWO_COUNT = 2;
const ZERO_COUNT = 0;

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

async function seedPendingPushDelivery(input: {
  readonly userId: string;
  readonly type: "alert_fired" | "order_filled" | "email_limit_reached";
  readonly payload: Readonly<Record<string, unknown>>;
}): Promise<string> {
  const inserted = await db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: input.userId,
      type: input.type,
      payload: input.payload,
      createdAt: BASE_NOW,
    }),
  );
  if (inserted === null) throw new Error("Expected notification insert to succeed.");

  const row = await db
    .insertInto("notification_deliveries")
    .values({
      notification_id: inserted.id,
      channel: "push",
      status: "pending",
      scheduled_at: BASE_NOW,
      created_at: BASE_NOW,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function dispatchWithFakePush(sendPush: PushSendFunction): Promise<number> {
  const pushSender = createPushChannelSender({ db, sendPush, appOrigin: APP_ORIGIN });
  const senders = new Map<NotificationChannel, ChannelSender>([["push", pushSender]]);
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

function createPushError(statusCode: number, message: string): Error & { readonly statusCode: number } {
  const error = new Error(message) as Error & { statusCode: number };
  error.statusCode = statusCode;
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

describe("createPushChannelSender payload & delivery", () => {
  it("sends JSON payload containing title, body, and target url", async () => {
    const user = await createTestUser("push-payload");
    await savePushSubscription(db, {
      userId: user.id,
      endpoint: ENDPOINT_ONE,
      p256dh: P256DH_ONE,
      auth: AUTH_ONE,
      now: BASE_NOW,
    });
    const deliveryId = await seedPendingPushDelivery({
      userId: user.id,
      type: "alert_fired",
      payload: { symbol: "FPT", condition: "Giá >= 130.000" },
    });

    const sent: Array<{ readonly endpoint: string; readonly payload: string }> = [];
    const claimed = await dispatchWithFakePush(async (subscription, payload) => {
      sent.push({ endpoint: subscription.endpoint, payload });
    });

    expect(claimed).toBe(ONE_COUNT);
    expect(sent).toHaveLength(ONE_COUNT);
    expect(sent[0]?.endpoint).toBe(ENDPOINT_ONE);

    const parsed = JSON.parse(sent[0]?.payload ?? "{}") as {
      readonly title?: string;
      readonly body?: string;
      readonly url?: string;
    };
    expect(parsed.title).toContain("FPT");
    expect(parsed.body).toContain("FPT");
    expect(parsed.url).toBe(`${APP_ORIGIN}/symbol/FPT`);

    const row = await db
      .selectFrom("notification_deliveries")
      .select(["status", "sent_at"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("sent");
    expect(row.sent_at).not.toBeNull();
  });
});

async function seedTwoSubscriptions(userId: string): Promise<void> {
  await savePushSubscription(db, {
    userId,
    endpoint: ENDPOINT_ONE,
    p256dh: P256DH_ONE,
    auth: AUTH_ONE,
    now: BASE_NOW,
  });
  await savePushSubscription(db, {
    userId,
    endpoint: ENDPOINT_TWO,
    p256dh: P256DH_TWO,
    auth: AUTH_TWO,
    now: BASE_NOW,
  });
}

describe("createPushChannelSender partial 410 cleanup (Ruling 6)", () => {
  it("deletes only the 410 subscription, keeps the other subscription intact, and marks delivery sent", async () => {
    const user = await createTestUser("push-410-partial");
    await seedTwoSubscriptions(user.id);
    const deliveryId = await seedPendingPushDelivery({
      userId: user.id,
      type: "order_filled",
      payload: { symbol: "HPG", side: "buy", filledQty: 100, avgPrice: 28_000 },
    });

    const deliveredEndpoints: string[] = [];
    await dispatchWithFakePush(async (subscription, payload) => {
      if (subscription.endpoint === ENDPOINT_ONE) {
        throw createPushError(HTTP_GONE, "Gone: subscription expired");
      }
      const parsed = JSON.parse(payload) as { readonly url?: string };
      expect(parsed.url).toBe(`${APP_ORIGIN}/trade`);
      deliveredEndpoints.push(subscription.endpoint);
    });

    expect(deliveredEndpoints).toEqual([ENDPOINT_TWO]);

    const remaining = await listPushSubscriptions(db, user.id);
    expect(remaining).toHaveLength(ONE_COUNT);
    expect(remaining[0]?.endpoint).toBe(ENDPOINT_TWO);

    const delivery = await db
      .selectFrom("notification_deliveries")
      .select(["status", "sent_at"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("sent");
    expect(delivery.sent_at).not.toBeNull();
  });
});

describe("createPushChannelSender all-expired cleanup (Ruling 6)", () => {
  it("deletes all 404/410 subscriptions and marks delivery dead when none succeed", async () => {
    const user = await createTestUser("push-all-gone");
    await seedTwoSubscriptions(user.id);
    const deliveryId = await seedPendingPushDelivery({
      userId: user.id,
      type: "email_limit_reached",
      payload: { limit: 20 },
    });

    let callCount = ZERO_COUNT;
    await dispatchWithFakePush(async (subscription) => {
      callCount += ONE_COUNT;
      const status = subscription.endpoint === ENDPOINT_ONE ? HTTP_NOT_FOUND : HTTP_GONE;
      throw createPushError(status, `HTTP ${String(status)} subscription invalid`);
    });

    expect(callCount).toBe(TWO_COUNT);
    const remaining = await listPushSubscriptions(db, user.id);
    expect(remaining).toHaveLength(ZERO_COUNT);

    const delivery = await db
      .selectFrom("notification_deliveries")
      .select(["status", "error"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("dead");
    expect(delivery.error).not.toBeNull();
  });
});

describe("createPushChannelSender transient errors", () => {
  it("retries transient push errors without deleting subscriptions", async () => {
    const user = await createTestUser("push-transient");
    await savePushSubscription(db, {
      userId: user.id,
      endpoint: ENDPOINT_ONE,
      p256dh: P256DH_ONE,
      auth: AUTH_ONE,
      now: BASE_NOW,
    });
    const deliveryId = await seedPendingPushDelivery({
      userId: user.id,
      type: "alert_fired",
      payload: { symbol: "VCB" },
    });

    await dispatchWithFakePush(async () => {
      throw createPushError(HTTP_INTERNAL_ERROR, "Internal Server Error");
    });

    const remaining = await listPushSubscriptions(db, user.id);
    expect(remaining).toHaveLength(ONE_COUNT);

    const delivery = await db
      .selectFrom("notification_deliveries")
      .select(["status", "attempts"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("pending");
    expect(delivery.attempts).toBe(ONE_COUNT);
  });
});
