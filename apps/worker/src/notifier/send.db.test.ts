import { randomUUID } from "node:crypto";

import type { NotificationChannel, NotificationType } from "@gemtrade/contracts";
import { closeDb, createDb, type DB } from "@gemtrade/db";
import { disableEmailCategory, insertNotification, verifyUnsubscribe } from "@gemtrade/notification-store";
import type { Kysely } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { silentLog, TEST_DATABASE_URL } from "../matcher/test-support.js";
import { dispatchPending } from "./dispatch.js";
import type { RenderedMessage } from "./email-templates.js";
import {
  type ChannelSender,
  createEmailChannelSender,
  type DeliveryTarget,
  sendDue,
  type SendResult,
} from "./send.js";

const EMAIL_DOMAIN = "@wk-notifier-send-test.example";
const APP_ORIGIN = "https://gemtrade.local";
const TEST_LINK_SECRET = "test-notify-link-secret-32-chars-minimum";

// 2030-01-08 10:00:00 VN (UTC+7)
const BASE_NOW = new Date("2030-01-08T03:00:00.000Z");
// 2030-01-08 07:00:00 VN (UTC+7) — quiet-hours end
const QUIET_END_VN = new Date("2030-01-08T00:00:00.000Z");
// 2030-01-07 22:30:00 VN (UTC+7) — inside quiet hours
const QUIET_2230_VN = new Date("2030-01-07T15:30:00.000Z");
// 2030-01-07 23:15:00 VN (UTC+7) — inside quiet hours
const QUIET_2315_VN = new Date("2030-01-07T16:15:00.000Z");
const DISPATCH_LAG_MS = 2_000;
const TWO_DELIVERIES = 2;
const SMTP_550_CODE = 550;
const SMTP_421_CODE = 421;

const MS_PER_SECOND = 1_000;
const SECONDS_PER_MINUTE = 60;
const MS_PER_MINUTE = SECONDS_PER_MINUTE * MS_PER_SECOND;
const EMAIL_NORMAL_DELAY_MS = MS_PER_MINUTE;
const STEP_SECONDS_BETWEEN_BURST = 20;
const STEP_BURST_MS = STEP_SECONDS_BETWEEN_BURST * MS_PER_SECOND;
const STALE_OVER_MINUTES = 6;
const STALE_UNDER_MINUTES = 4;

const BATCH_SIZE = 50;
const ZERO_COUNT = 0;
const ONE_COUNT = 1;
const THREE_DELIVERIES = 3;
const FIVE_DELIVERIES = 5;
const QUIET_DELIVERIES = 2;
const UUID_PREFIX_LEN = 8;
const BACKOFF_FIRST_MIN = 1;
const BACKOFF_SECOND_MIN = 2;
const BACKOFF_THIRD_MIN = 5;
const BACKOFF_FOURTH_MIN = 15;
const BACKOFF_FIFTH_MIN = 30;
const EXPECTED_BACKOFF_MINUTES = [
  BACKOFF_FIRST_MIN,
  BACKOFF_SECOND_MIN,
  BACKOFF_THIRD_MIN,
  BACKOFF_FOURTH_MIN,
  BACKOFF_FIFTH_MIN,
] as const;
const DEAD_AFTER_ATTEMPTS = 6;

const db = createDb(TEST_DATABASE_URL);

interface RecordedSend {
  readonly target: DeliveryTarget;
  readonly message: RenderedMessage;
}

interface FakeSenderControl {
  readonly sender: ChannelSender;
  readonly sent: RecordedSend[];
  setNextResult(result: SendResult): void;
}

function createFakeEmailSender(): FakeSenderControl {
  const sent: RecordedSend[] = [];
  let nextResult: SendResult = { ok: true };
  const sender: ChannelSender = {
    channel: "email",
    send(target: DeliveryTarget, message: RenderedMessage): Promise<SendResult> {
      sent.push({ target, message });
      return Promise.resolve(nextResult);
    },
  };
  return {
    sender,
    sent,
    setNextResult(result: SendResult): void {
      nextResult = result;
    },
  };
}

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

async function seedPendingEmailDelivery(input: {
  readonly userId: string;
  readonly createdAt: Date;
  readonly scheduledAt: Date;
  readonly status?: "pending" | "sending";
  readonly type?: NotificationType;
  readonly payload?: Record<string, unknown>;
}): Promise<string> {
  const notif = await db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: input.userId,
      type: input.type ?? "alert_fired",
      payload: input.payload ?? { symbol: "FPT", condition: "Giá >= 130.000" },
      createdAt: input.createdAt,
    }),
  );
  if (notif === null) {
    throw new Error("Expected notification insert");
  }
  const delivery = await db
    .insertInto("notification_deliveries")
    .values({
      notification_id: notif.id,
      channel: "email",
      status: input.status ?? "pending",
      scheduled_at: input.scheduledAt,
      created_at: input.createdAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return delivery.id;
}

function makeDeps(clock: { current: Date }, sender: ChannelSender) {
  const senders = new Map<NotificationChannel, ChannelSender>([["email", sender]]);
  return {
    db,
    now: () => clock.current,
    log: silentLog,
    senders,
    appOrigin: APP_ORIGIN,
    notifyLinkSecret: TEST_LINK_SECRET,
  };
}

function extractUnsubscribeToken(text: string): string {
  const match = /\/api\/v1\/notifications\/unsubscribe\?token=([^\s"<]+)/.exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`Missing unsubscribe URL in message: ${text}`);
  }
  return match[1];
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

describe("sendDue burst digest (> 3)", () => {
  it("groups 5 email deliveries within 2 minutes into 1 digest with shared digest_id", async () => {
    const user = await createTestUser("burst5");
    const ids: string[] = [];
    for (let index = 0; index < FIVE_DELIVERIES; index += 1) {
      const createdAt = new Date(BASE_NOW.getTime() - (FIVE_DELIVERIES - index) * STEP_BURST_MS);
      const scheduledAt = new Date(createdAt.getTime() + EMAIL_NORMAL_DELAY_MS);
      ids.push(
        await seedPendingEmailDelivery({
          userId: user.id,
          createdAt,
          scheduledAt,
          payload: { symbol: `SYM${String(index)}`, condition: "Giá > <script>100</script>" },
        }),
      );
    }

    const fake = createFakeEmailSender();
    const clock = { current: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS) };
    const processed = await sendDue(makeDeps(clock, fake.sender), { batchSize: BATCH_SIZE });

    expect(processed).toBe(FIVE_DELIVERIES);
    expect(fake.sent).toHaveLength(ONE_COUNT);
    const sentMail = fake.sent[0];
    expect(sentMail?.target.email).toBe(user.email);
    expect(sentMail?.message.subject).toBe(`GemTrade: ${String(FIVE_DELIVERIES)} thông báo mới`);
    expect(sentMail?.message.html).not.toContain("<script>");
    expect(sentMail?.message.html).toContain("&lt;script&gt;");

    const token = extractUnsubscribeToken(sentMail?.message.text ?? "");
    expect(verifyUnsubscribe(TEST_LINK_SECRET, token)).toEqual({ userId: user.id, category: "alerts" });

    const rows = await db
      .selectFrom("notification_deliveries")
      .select(["id", "status", "digest_id", "sent_at"])
      .where("id", "in", ids)
      .execute();

    expect(rows).toHaveLength(FIVE_DELIVERIES);
    const digestIds = new Set(rows.map((row) => row.digest_id));
    expect(digestIds.size).toBe(ONE_COUNT);
    const [sharedDigestId] = [...digestIds];
    expect(sharedDigestId).not.toBeNull();
    for (const row of rows) {
      expect(row.status).toBe("sent");
      expect(row.sent_at).not.toBeNull();
    }
  });
});

describe("sendDue individual threshold (<= 3)", () => {
  it("sends 3 email deliveries separately when at or below the > 3 burst threshold", async () => {
    const user = await createTestUser("burst3");
    const ids: string[] = [];
    for (let index = 0; index < THREE_DELIVERIES; index += 1) {
      const createdAt = new Date(BASE_NOW.getTime() - (THREE_DELIVERIES - index) * STEP_BURST_MS);
      const scheduledAt = new Date(createdAt.getTime() + EMAIL_NORMAL_DELAY_MS);
      ids.push(await seedPendingEmailDelivery({ userId: user.id, createdAt, scheduledAt }));
    }

    const fake = createFakeEmailSender();
    const clock = { current: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS) };
    const processed = await sendDue(makeDeps(clock, fake.sender), { batchSize: BATCH_SIZE });

    expect(processed).toBe(THREE_DELIVERIES);
    expect(fake.sent).toHaveLength(THREE_DELIVERIES);
    for (const record of fake.sent) {
      expect(record.message.subject).toContain("Cảnh báo FPT");
      const token = extractUnsubscribeToken(record.message.text);
      expect(verifyUnsubscribe(TEST_LINK_SECRET, token)).toEqual({ userId: user.id, category: "alerts" });
    }

    const rows = await db
      .selectFrom("notification_deliveries")
      .select(["status", "digest_id"])
      .where("id", "in", ids)
      .execute();
    for (const row of rows) {
      expect(row.status).toBe("sent");
      expect(row.digest_id).toBeNull();
    }
  });
});

describe("sendDue quiet-hours digest", () => {
  it("sends quiet-hours deferred deliveries at 07:00 VN as one digest", async () => {
    const user = await createTestUser("quiet0700");
    const ids: string[] = [];
    for (let index = 0; index < QUIET_DELIVERIES; index += 1) {
      const createdAt = new Date(QUIET_2230_VN.getTime() + index * MS_PER_MINUTE);
      ids.push(
        await seedPendingEmailDelivery({
          userId: user.id,
          createdAt,
          scheduledAt: QUIET_END_VN,
        }),
      );
    }

    const fake = createFakeEmailSender();
    const clock = { current: QUIET_END_VN };
    const processed = await sendDue(makeDeps(clock, fake.sender), { batchSize: BATCH_SIZE });

    expect(processed).toBe(QUIET_DELIVERIES);
    expect(fake.sent).toHaveLength(ONE_COUNT);
    expect(fake.sent[0]?.message.subject).toBe(`GemTrade: ${String(QUIET_DELIVERIES)} thông báo mới`);

    const rows = await db
      .selectFrom("notification_deliveries")
      .select(["status", "digest_id"])
      .where("id", "in", ids)
      .execute();
    const digestIds = new Set(rows.map((row) => row.digest_id));
    expect(digestIds.size).toBe(ONE_COUNT);
    expect([...digestIds][0]).not.toBeNull();
    for (const row of rows) {
      expect(row.status).toBe("sent");
    }
  });
});

describe("sendDue retry backoff", () => {
  it("retries transient errors with 1, 2, 5, 15, 30 min backoff then marks dead", async () => {
    const user = await createTestUser("retry");
    const createdAt = new Date(BASE_NOW.getTime() - EMAIL_NORMAL_DELAY_MS);
    const deliveryId = await seedPendingEmailDelivery({
      userId: user.id,
      createdAt,
      scheduledAt: BASE_NOW,
    });

    const fake = createFakeEmailSender();
    fake.setNextResult({ ok: false, permanent: false, error: "SMTP 421 temporary failure" });
    const clock = { current: BASE_NOW };
    const deps = makeDeps(clock, fake.sender);

    for (let index = 0; index < EXPECTED_BACKOFF_MINUTES.length; index += 1) {
      const expectedDelayMin = EXPECTED_BACKOFF_MINUTES[index];
      if (expectedDelayMin === undefined) throw new Error("Missing expected delay");

      const runAt = clock.current;
      const count = await sendDue(deps, { batchSize: BATCH_SIZE });
      expect(count).toBe(ONE_COUNT);

      const row = await db
        .selectFrom("notification_deliveries")
        .select(["status", "attempts", "scheduled_at", "error"])
        .where("id", "=", deliveryId)
        .executeTakeFirstOrThrow();

      expect(row.status).toBe("pending");
      expect(row.attempts).toBe(index + ONE_COUNT);
      expect(row.scheduled_at.getTime()).toBe(runAt.getTime() + expectedDelayMin * MS_PER_MINUTE);
      expect(row.error).toContain("SMTP 421");

      clock.current = row.scheduled_at;
    }

    // 6th failure (after 5 retries) transitions permanently to dead
    const finalCount = await sendDue(deps, { batchSize: BATCH_SIZE });
    expect(finalCount).toBe(ONE_COUNT);

    const finalRow = await db
      .selectFrom("notification_deliveries")
      .select(["status", "attempts", "error"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();

    expect(finalRow.status).toBe("dead");
    expect(finalRow.attempts).toBe(DEAD_AFTER_ATTEMPTS);
    expect(finalRow.error).toContain("SMTP 421");

    const afterDead = await sendDue(deps, { batchSize: BATCH_SIZE });
    expect(afterDead).toBe(ZERO_COUNT);
  });
});

describe("sendDue stale sending recovery", () => {
  it("recovers sending rows older than 5 minutes to pending while leaving newer sending rows untouched", async () => {
    const user = await createTestUser("stale");
    const staleScheduledAt = new Date(BASE_NOW.getTime() - STALE_OVER_MINUTES * MS_PER_MINUTE);
    const freshScheduledAt = new Date(BASE_NOW.getTime() - STALE_UNDER_MINUTES * MS_PER_MINUTE);

    const staleId = await seedPendingEmailDelivery({
      userId: user.id,
      createdAt: staleScheduledAt,
      scheduledAt: staleScheduledAt,
      status: "sending",
    });
    const freshId = await seedPendingEmailDelivery({
      userId: user.id,
      createdAt: freshScheduledAt,
      scheduledAt: freshScheduledAt,
      status: "sending",
    });

    const fake = createFakeEmailSender();
    const clock = { current: BASE_NOW };
    const processed = await sendDue(makeDeps(clock, fake.sender), { batchSize: BATCH_SIZE });

    expect(processed).toBe(ONE_COUNT);
    expect(fake.sent).toHaveLength(ONE_COUNT);

    const staleRow = await db
      .selectFrom("notification_deliveries")
      .select("status")
      .where("id", "=", staleId)
      .executeTakeFirstOrThrow();
    const freshRow = await db
      .selectFrom("notification_deliveries")
      .select("status")
      .where("id", "=", freshId)
      .executeTakeFirstOrThrow();

    expect(staleRow.status).toBe("sent");
    expect(freshRow.status).toBe("sending");
  });
});

describe("dispatchPending -> sendDue end-to-end lag", () => {
  it("sends individual emails when dispatchPending runs with realistic lag", async () => {
    const dayUser = await createTestUser("e2e-day");
    for (let index = 0; index < TWO_DELIVERIES; index += 1) {
      await db.transaction().execute((trx) =>
        insertNotification(trx, {
          userId: dayUser.id,
          type: "alert_fired",
          payload: { symbol: "FPT", condition: `Giá >= ${String(index)}` },
          createdAt: BASE_NOW,
        }),
      );
    }

    const dispatchNow = new Date(BASE_NOW.getTime() + DISPATCH_LAG_MS);
    await dispatchPending({ db, now: () => dispatchNow, log: silentLog }, { batchSize: BATCH_SIZE });

    const fake = createFakeEmailSender();
    const clock = { current: new Date(dispatchNow.getTime() + EMAIL_NORMAL_DELAY_MS) };
    await sendDue(makeDeps(clock, fake.sender), { batchSize: BATCH_SIZE });

    expect(fake.sent).toHaveLength(TWO_DELIVERIES);
    const dayDeliveries = await db
      .selectFrom("notification_deliveries")
      .innerJoin("notifications", "notifications.id", "notification_deliveries.notification_id")
      .select(["notification_deliveries.status", "notification_deliveries.digest_id"])
      .where("notifications.user_id", "=", dayUser.id)
      .execute();
    expect(dayDeliveries).toHaveLength(TWO_DELIVERIES);
    for (const row of dayDeliveries) {
      expect(row.status).toBe("sent");
      expect(row.digest_id).toBeNull();
    }
  });
});

describe("dispatchPending -> sendDue quiet hours", () => {
  it("coalesces quiet-hours notifications from 22:30 and 23:15 VN into 1 digest at 07:00 VN", async () => {
    const quietUser = await createTestUser("e2e-quiet");
    for (const quietTime of [QUIET_2230_VN, QUIET_2315_VN]) {
      await db.transaction().execute((trx) =>
        insertNotification(trx, {
          userId: quietUser.id,
          type: "alert_fired",
          payload: { symbol: "VCB", condition: "Giá > 90.000" },
          createdAt: quietTime,
        }),
      );
      await dispatchPending(
        { db, now: () => new Date(quietTime.getTime() + DISPATCH_LAG_MS), log: silentLog },
        { batchSize: BATCH_SIZE },
      );
    }

    const quietFake = createFakeEmailSender();
    const morningClock = { current: QUIET_END_VN };
    await sendDue(makeDeps(morningClock, quietFake.sender), { batchSize: BATCH_SIZE });

    expect(quietFake.sent).toHaveLength(ONE_COUNT);
    expect(quietFake.sent[0]?.message.subject).toBe(`GemTrade: ${String(TWO_DELIVERIES)} thông báo mới`);
  });
});

describe("sendDue permanent SMTP errors", () => {
  it("marks permanent failures dead on attempt 1 and classifies SMTP 5xx vs 4xx", async () => {
    const user = await createTestUser("perm550");
    const deliveryId = await seedPendingEmailDelivery({
      userId: user.id,
      createdAt: BASE_NOW,
      scheduledAt: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS),
    });

    const smtp550Sender = createEmailChannelSender({
      send: () => Promise.reject(Object.assign(new Error("Mailbox unavailable"), { responseCode: SMTP_550_CODE })),
    });
    const smtp421Sender = createEmailChannelSender({
      send: () => Promise.reject(Object.assign(new Error("Try again later"), { responseCode: SMTP_421_CODE })),
    });

    const transientResult = await smtp421Sender.send(
      { userId: user.id, email: user.email, category: "alerts" },
      { subject: "s", text: "t", html: "h" },
    );
    expect(transientResult).toEqual({ ok: false, permanent: false, error: "Try again later" });

    const clock = { current: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS) };
    const processed = await sendDue(makeDeps(clock, smtp550Sender), { batchSize: BATCH_SIZE });
    expect(processed).toBe(ONE_COUNT);

    const row = await db
      .selectFrom("notification_deliveries")
      .select(["status", "attempts", "error"])
      .where("id", "=", deliveryId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("dead");
    expect(row.attempts).toBe(ONE_COUNT);
    expect(row.error).toContain("Mailbox unavailable");
  });
});

describe("sendDue sender exception isolation", () => {
  it("catches unexpected sender throws so later units in the same batch still send", async () => {
    const firstUser = await createTestUser("throw-first");
    const secondUser = await createTestUser("throw-second");
    const firstId = await seedPendingEmailDelivery({
      userId: firstUser.id,
      createdAt: BASE_NOW,
      scheduledAt: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS),
    });
    const secondId = await seedPendingEmailDelivery({
      userId: secondUser.id,
      createdAt: new Date(BASE_NOW.getTime() + MS_PER_SECOND),
      scheduledAt: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS + MS_PER_SECOND),
    });

    const throwingSender: ChannelSender = {
      channel: "email",
      send(target: DeliveryTarget): Promise<SendResult> {
        if (target.userId === firstUser.id) {
          return Promise.reject(new Error("Unexpected transport crash"));
        }
        return Promise.resolve({ ok: true });
      },
    };

    const clock = { current: new Date(BASE_NOW.getTime() + EMAIL_NORMAL_DELAY_MS + MS_PER_SECOND) };
    const processed = await sendDue(makeDeps(clock, throwingSender), { batchSize: BATCH_SIZE });
    expect(processed).toBe(TWO_DELIVERIES);

    const firstRow = await db
      .selectFrom("notification_deliveries")
      .select(["status", "attempts", "error"])
      .where("id", "=", firstId)
      .executeTakeFirstOrThrow();
    const secondRow = await db
      .selectFrom("notification_deliveries")
      .select("status")
      .where("id", "=", secondId)
      .executeTakeFirstOrThrow();

    expect(firstRow.status).toBe("pending");
    expect(firstRow.attempts).toBe(ONE_COUNT);
    expect(firstRow.error).toContain("Unexpected transport crash");
    expect(secondRow.status).toBe("sent");
  });
});

describe("sendDue preference re-check on claim (R6)", () => {
  it("skips quiet-deferred email when user disables that category before quiet hours end", async () => {
    const user = await createTestUser("r6-unsub-overnight");
    const inserted = await db.transaction().execute((trx) =>
      insertNotification(trx, {
        userId: user.id,
        type: "alert_fired",
        payload: { symbol: "FPT", condition: "Giá >= 130.000" },
        createdAt: QUIET_2315_VN,
      }),
    );
    expect(inserted).not.toBeNull();
    const notifId = inserted?.id ?? "";

    await dispatchPending({ db, now: () => QUIET_2315_VN, log: silentLog }, { batchSize: BATCH_SIZE });
    await disableEmailCategory(db, { userId: user.id, category: "alerts" });

    const fake = createFakeEmailSender();
    const clock = { current: QUIET_END_VN };
    const processed = await sendDue(makeDeps(clock, fake.sender), { batchSize: BATCH_SIZE });

    expect(processed).toBe(ZERO_COUNT);
    expect(fake.sent).toHaveLength(ZERO_COUNT);

    const delivery = await db
      .selectFrom("notification_deliveries")
      .select("status")
      .where("notification_id", "=", notifId)
      .where("channel", "=", "email")
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("skipped");
  });
});

describe("sendDue: opt-in calendar category (BR-129)", () => {
  async function plannedCalendarEmail(name: string) {
    const user = await createTestUser(name);
    await db
      .insertInto("notification_preferences")
      .values({ user_id: user.id, category: "calendar", channel: "email", enabled: true })
      .execute();
    await db.transaction().execute((trx) =>
      insertNotification(trx, {
        userId: user.id,
        type: "calendar_event",
        payload: { symbol: "FPT", kind: "ex_date", date: "2030-01-09", title: "FPT giao dịch không hưởng quyền" },
        createdAt: QUIET_2315_VN,
      }),
    );
    await dispatchPending({ db, now: () => QUIET_2315_VN, log: silentLog }, { batchSize: BATCH_SIZE });
    return user;
  }

  it("sends a calendar email while the user stays opted in", async () => {
    await plannedCalendarEmail("cal-opted-in");
    const fake = createFakeEmailSender();
    await sendDue(makeDeps({ current: QUIET_END_VN }, fake.sender), { batchSize: BATCH_SIZE });
    expect(fake.sent).toHaveLength(ONE_COUNT);
  });

  it("skips a planned calendar email once the opt-in row is removed (back to the default off)", async () => {
    const user = await plannedCalendarEmail("cal-opted-out");
    await db.deleteFrom("notification_preferences").where("user_id", "=", user.id).execute();

    const fake = createFakeEmailSender();
    await sendDue(makeDeps({ current: QUIET_END_VN }, fake.sender), { batchSize: BATCH_SIZE });

    expect(fake.sent).toHaveLength(ZERO_COUNT);
    const delivery = await db
      .selectFrom("notification_deliveries as nd")
      .innerJoin("notifications as n", "n.id", "nd.notification_id")
      .select("nd.status")
      .where("n.user_id", "=", user.id)
      .executeTakeFirstOrThrow();
    expect(delivery.status).toBe("skipped");
  });
});
