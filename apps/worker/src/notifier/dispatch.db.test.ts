import { randomUUID } from "node:crypto";

import type { NotificationType } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { insertNotification } from "@gemtrade/notification-store";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { silentLog, TEST_DATABASE_URL } from "../matcher/test-support.js";
import { dispatchPending } from "./dispatch.js";

const EMAIL_DOMAIN = "@wk-notifier-test.example";
// 2030-01-07 10:00:00 VN (UTC+7) — outside default quiet hours (22:00-07:00)
const VN_DAY_NOW = new Date("2030-01-07T03:00:00.000Z");
const VN_DAY_DATE = "2030-01-07";
// 2030-01-07 00:00:00 VN (UTC+7) — exact start of today's VN date
const VN_DAY_START_UTC = new Date("2030-01-06T17:00:00.000Z");
// 2030-01-06 23:59:59 VN (UTC+7) — 1 second before today's VN date
const VN_PREV_DAY_END_UTC = new Date("2030-01-06T16:59:59.000Z");

const DAILY_EMAIL_LIMIT = 20;
const SINGLE_COUNT = 1;
const ZERO_COUNT = 0;
const TWO_CHANNELS = 2;
const DEFAULT_BATCH = 50;
const ONE_ROW_BATCH = 1;
const LOCK_TEST_TIMEOUT_MS = 2000;
const STEP_MS = 1000;
const TOTAL_LIMIT_TEST_NOTIFS = 21;
const DIGEST_GROUP_SIZE = 5;
const INDIVIDUAL_UNDER_LIMIT = 18;
const INDIVIDUAL_AT_LIMIT = 19;
const TELEGRAM_CHAT_BASE = 900_000_000;
const RACE_NOTIF_COUNT = 6;
const RACE_BATCH_SIZE = 3;
const UUID_SLICE_LENGTH = 8;

const db = createDb(TEST_DATABASE_URL);
const dbSecond = createDb(TEST_DATABASE_URL);

let chatSeq = 0;

async function cleanupTestUsers(database: Kysely<DB>): Promise<void> {
  await database.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
}

async function createTestUser(name: string, options?: { readonly telegram?: boolean }): Promise<string> {
  const unique = `${name}-${randomUUID().slice(0, UUID_SLICE_LENGTH)}`;
  const row = await db
    .insertInto("users")
    .values({
      email: `${unique}${EMAIL_DOMAIN}`,
      password_hash: "test-hash",
      nickname: unique,
      email_verified_at: VN_DAY_NOW,
      terms_accepted_at: VN_DAY_NOW,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  if (options?.telegram === true) {
    chatSeq += 1;
    await db
      .insertInto("telegram_chats")
      .values({ user_id: row.id, chat_id: TELEGRAM_CHAT_BASE + chatSeq, linked_at: VN_DAY_NOW })
      .execute();
  }
  return row.id;
}

async function seedNotification(input: {
  readonly userId: string;
  readonly type?: NotificationType;
  readonly createdAt?: Date;
  readonly dispatchedAt?: Date | null;
}): Promise<string> {
  const created = await db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: input.userId,
      type: input.type ?? "alert_fired",
      payload: { symbol: "FPT" },
      createdAt: input.createdAt ?? VN_DAY_NOW,
    }),
  );
  if (created === null) {
    throw new Error("Expected notification to be inserted");
  }
  if (input.dispatchedAt !== undefined && input.dispatchedAt !== null) {
    await db
      .updateTable("notifications")
      .set({ dispatched_at: input.dispatchedAt })
      .where("id", "=", created.id)
      .execute();
  }
  return created.id;
}

async function seedManyNotifications(userId: string, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(await seedNotification({ userId, createdAt: new Date(VN_DAY_NOW.getTime() + index * STEP_MS) }));
  }
  return ids;
}

async function seedSentEmailDelivery(input: {
  readonly userId: string;
  readonly sentAt: Date;
  readonly digestId?: string;
}): Promise<void> {
  const notifId = await seedNotification({
    userId: input.userId,
    createdAt: input.sentAt,
    dispatchedAt: input.sentAt,
  });
  await db
    .insertInto("notification_deliveries")
    .values({
      notification_id: notifId,
      channel: "email",
      status: "sent",
      scheduled_at: input.sentAt,
      sent_at: input.sentAt,
      digest_id: input.digestId ?? null,
      created_at: input.sentAt,
    })
    .execute();
}

async function seedSentBatch(input: {
  readonly userId: string;
  readonly individualCount: number;
  readonly digestGroupSize: number;
}): Promise<void> {
  for (let index = 0; index < input.individualCount; index += 1) {
    await seedSentEmailDelivery({ userId: input.userId, sentAt: VN_DAY_START_UTC });
  }
  const digestId = randomUUID();
  for (let index = 0; index < input.digestGroupSize; index += 1) {
    await seedSentEmailDelivery({ userId: input.userId, sentAt: VN_DAY_NOW, digestId });
  }
}

function createDeferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolveDeferred: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });
  return { promise, resolve: resolveDeferred };
}

beforeAll(async () => {
  await cleanupTestUsers(db);
});

beforeEach(async () => {
  await cleanupTestUsers(db);
});

afterAll(async () => {
  await cleanupTestUsers(db);
  await closeDb(dbSecond);
  await closeDb(db);
});

describe("dispatchPending idempotency", () => {
  it("is idempotent across repeated runs and creates one delivery per channel", async () => {
    const userId = await createTestUser("idem", { telegram: true });
    const notifId = await seedNotification({ userId });

    const firstCount = await dispatchPending(
      { db, now: () => VN_DAY_NOW, log: silentLog },
      { batchSize: DEFAULT_BATCH },
    );
    const secondCount = await dispatchPending(
      { db, now: () => VN_DAY_NOW, log: silentLog },
      { batchSize: DEFAULT_BATCH },
    );

    expect(firstCount).toBe(SINGLE_COUNT);
    expect(secondCount).toBe(ZERO_COUNT);

    const deliveries = await db
      .selectFrom("notification_deliveries")
      .select(["channel", "status"])
      .where("notification_id", "=", notifId)
      .orderBy("channel", "asc")
      .execute();

    expect(deliveries).toEqual([
      { channel: "email", status: "pending" },
      { channel: "telegram", status: "pending" },
    ]);
    expect(deliveries).toHaveLength(TWO_CHANNELS);
  });
});

describe("dispatchPending concurrency", () => {
  it("skips locked notifications across concurrent connections", async () => {
    const userId = await createTestUser("concurrent");
    const notif1 = await seedNotification({ userId, createdAt: new Date(VN_DAY_NOW.getTime() - STEP_MS) });
    const notif2 = await seedNotification({ userId, createdAt: VN_DAY_NOW });

    const lockAcquired = createDeferred();
    const releaseLock = createDeferred();

    const lockHolder = db.transaction().execute(async (trx) => {
      await trx.selectFrom("notifications").select("id").where("id", "=", notif1).forUpdate().executeTakeFirstOrThrow();
      lockAcquired.resolve();
      await releaseLock.promise;
    });

    try {
      await lockAcquired.promise;

      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let dispatchedWhileLocked: number;
      try {
        dispatchedWhileLocked = await Promise.race([
          dispatchPending({ db: dbSecond, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: ONE_ROW_BATCH }),
          new Promise<never>((_resolve, reject) => {
            timeoutId = setTimeout(
              () => reject(new Error("dispatchPending blocked on locked row (missing SKIP LOCKED)")),
              LOCK_TEST_TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }

      expect(dispatchedWhileLocked).toBe(SINGLE_COUNT);

      const notif2Deliveries = await dbSecond
        .selectFrom("notification_deliveries")
        .select(["notification_id", "channel"])
        .where("notification_id", "=", notif2)
        .execute();
      expect(notif2Deliveries).toEqual([{ notification_id: notif2, channel: "email" }]);

      const notif1Deliveries = await dbSecond
        .selectFrom("notification_deliveries")
        .select("id")
        .where("notification_id", "=", notif1)
        .execute();
      expect(notif1Deliveries).toHaveLength(ZERO_COUNT);
    } finally {
      releaseLock.resolve();
      await lockHolder;
    }

    const afterRelease = await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });
    expect(afterRelease).toBe(SINGLE_COUNT);
  });
});

describe("dispatchPending batch race", () => {
  it("dispatches overlapping worker batches with zero duplicate deliveries", async () => {
    const userId = await createTestUser("race");
    const raceIds = await seedManyNotifications(userId, RACE_NOTIF_COUNT);

    const [countA, countB] = await Promise.all([
      dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: RACE_BATCH_SIZE }),
      dispatchPending({ db: dbSecond, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: RACE_BATCH_SIZE }),
    ]);
    expect(countA + countB).toBe(RACE_NOTIF_COUNT);

    const raceDeliveries = await db
      .selectFrom("notification_deliveries")
      .select("notification_id")
      .where("notification_id", "in", raceIds)
      .execute();
    expect(raceDeliveries).toHaveLength(RACE_NOTIF_COUNT);
  });
});

describe("dispatchPending daily email cap", () => {
  it("suppresses email on the 21st notification and creates one email_limit_reached without self-emailing", async () => {
    const userId = await createTestUser("limit21");
    const notifIds = await seedManyNotifications(userId, TOTAL_LIMIT_TEST_NOTIFS);

    const firstDispatched = await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });
    expect(firstDispatched).toBe(TOTAL_LIMIT_TEST_NOTIFS);

    const emailDeliveries = await db
      .selectFrom("notification_deliveries")
      .select(["notification_id", "channel"])
      .where("notification_id", "in", notifIds)
      .where("channel", "=", "email")
      .execute();
    expect(emailDeliveries).toHaveLength(DAILY_EMAIL_LIMIT);
    expect(emailDeliveries.some((row) => row.notification_id === notifIds[DAILY_EMAIL_LIMIT])).toBe(false);

    // Dispatch again so email_limit_reached gets dispatched without self-emailing
    await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });

    await db
      .updateTable("notification_deliveries")
      .set({ status: "sent", sent_at: VN_DAY_NOW })
      .where("notification_id", "in", notifIds)
      .where("channel", "=", "email")
      .execute();

    const twentySecondId = await seedNotification({
      userId,
      createdAt: new Date(VN_DAY_NOW.getTime() + TOTAL_LIMIT_TEST_NOTIFS * STEP_MS),
    });
    await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });

    const limitNotifs = await db
      .selectFrom("notifications")
      .select(["id", "dedupe_key", "payload", "dispatched_at"])
      .where("user_id", "=", userId)
      .where("type", "=", "email_limit_reached")
      .execute();

    expect(limitNotifs).toHaveLength(SINGLE_COUNT);
    expect(limitNotifs[0]?.dedupe_key).toBe(`email-limit:${VN_DAY_DATE}`);
    expect(limitNotifs[0]?.payload).toEqual({ date: VN_DAY_DATE, limit: DAILY_EMAIL_LIMIT });
    expect(limitNotifs[0]?.dispatched_at).not.toBeNull();

    const limitNotifId = limitNotifs[0]?.id ?? "";
    const extraEmailDeliveries = await db
      .selectFrom("notification_deliveries")
      .select("id")
      .where("notification_id", "in", [limitNotifId, twentySecondId])
      .where("channel", "=", "email")
      .execute();
    expect(extraEmailDeliveries).toHaveLength(ZERO_COUNT);
  });
});

describe("dispatchPending VN date and digest counting", () => {
  it("counts sent emails on today VN date with each digest_id counted as 1", async () => {
    const userUnder = await createTestUser("digest-under");
    await seedSentEmailDelivery({ userId: userUnder, sentAt: VN_PREV_DAY_END_UTC });
    await seedSentBatch({ userId: userUnder, individualCount: INDIVIDUAL_UNDER_LIMIT, digestGroupSize: DIGEST_GROUP_SIZE });
    const underNotifId = await seedNotification({ userId: userUnder });

    await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });

    const underDeliveries = await db
      .selectFrom("notification_deliveries")
      .select("channel")
      .where("notification_id", "=", underNotifId)
      .execute();
    expect(underDeliveries).toEqual([{ channel: "email" }]);

    const userAt = await createTestUser("digest-at");
    await seedSentBatch({ userId: userAt, individualCount: INDIVIDUAL_AT_LIMIT, digestGroupSize: DIGEST_GROUP_SIZE });
    const atNotifId = await seedNotification({ userId: userAt });

    await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });

    const atDeliveries = await db
      .selectFrom("notification_deliveries")
      .select("channel")
      .where("notification_id", "=", atNotifId)
      .execute();
    expect(atDeliveries).toHaveLength(ZERO_COUNT);

    const limitRows = await db
      .selectFrom("notifications")
      .select("dedupe_key")
      .where("user_id", "=", userAt)
      .where("type", "=", "email_limit_reached")
      .execute();
    expect(limitRows).toEqual([{ dedupe_key: `email-limit:${VN_DAY_DATE}` }]);
  });
});

const STALE_NOTIFICATION_HOURS = 25;
const MS_PER_HOUR = 3_600_000;

describe("dispatchPending age guard (R1)", () => {
  it("marks notification created 25 h ago as dispatched with 0 deliveries", async () => {
    const userId = await createTestUser("stale-25h");
    const staleCreatedAt = new Date(VN_DAY_NOW.getTime() - STALE_NOTIFICATION_HOURS * MS_PER_HOUR);
    const notifId = await seedNotification({ userId, createdAt: staleCreatedAt });

    const count = await dispatchPending({ db, now: () => VN_DAY_NOW, log: silentLog }, { batchSize: DEFAULT_BATCH });
    expect(count).toBe(SINGLE_COUNT);

    const notif = await db
      .selectFrom("notifications")
      .select("dispatched_at")
      .where("id", "=", notifId)
      .executeTakeFirstOrThrow();
    expect(notif.dispatched_at).not.toBeNull();

    const deliveries = await db
      .selectFrom("notification_deliveries")
      .select("id")
      .where("notification_id", "=", notifId)
      .execute();
    expect(deliveries).toHaveLength(ZERO_COUNT);
  });
});

const HALF_BURST_COUNT = 15;

describe("dispatchPending cross-batch daily email cap (R2)", () => {
  it("enforces 20 email/day cap across two consecutive batches of 15 before any email is sent", async () => {
    const userId = await createTestUser("cap-2x15");
    const batch1Ids = await seedManyNotifications(userId, HALF_BURST_COUNT);

    const dispatched1 = await dispatchPending(
      { db, now: () => VN_DAY_NOW, log: silentLog },
      { batchSize: DEFAULT_BATCH },
    );
    expect(dispatched1).toBe(HALF_BURST_COUNT);

    const batch2Ids = await seedManyNotifications(userId, HALF_BURST_COUNT);
    const dispatched2 = await dispatchPending(
      { db, now: () => new Date(VN_DAY_NOW.getTime() + STEP_MS * HALF_BURST_COUNT), log: silentLog },
      { batchSize: DEFAULT_BATCH },
    );
    expect(dispatched2).toBe(HALF_BURST_COUNT);

    const allIds = [...batch1Ids, ...batch2Ids];
    const emailDeliveries = await db
      .selectFrom("notification_deliveries")
      .select("id")
      .where("notification_id", "in", allIds)
      .where("channel", "=", "email")
      .execute();
    expect(emailDeliveries).toHaveLength(DAILY_EMAIL_LIMIT);

    const limitNotifs = await db
      .selectFrom("notifications")
      .select("dedupe_key")
      .where("user_id", "=", userId)
      .where("type", "=", "email_limit_reached")
      .execute();
    expect(limitNotifs).toEqual([{ dedupe_key: `email-limit:${VN_DAY_DATE}` }]);
  });
});
