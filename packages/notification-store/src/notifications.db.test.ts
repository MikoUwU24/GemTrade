import { type NotificationType } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";

import { insertNotification, publishNotification } from "./index.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/14";
const EMAIL_DOMAIN = "@notif-store-test.example";
const TEST_TIMESTAMP = new Date("2030-01-07T08:00:00.000Z");
const POLL_INTERVAL_MS = 25;
const WAIT_TIMEOUT_MS = 5000;
const EXPECTED_DUPLICATE_ROW_COUNT = 1;
const EXPECTED_NULL_DEDUPE_ROW_COUNT = 2;

const db = createDb(TEST_DATABASE_URL);
const publisher = new Redis(TEST_VALKEY_URL);
const subscriber = new Redis(TEST_VALKEY_URL);

async function createTestUser(name: string): Promise<string> {
  const row = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "test-hash",
      nickname: name,
      email_verified_at: TEST_TIMESTAMP,
      terms_accepted_at: TEST_TIMESTAMP,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function seedNotification(input: {
  readonly userId: string;
  readonly type: NotificationType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt?: Date;
  readonly dedupeKey?: string;
}): Promise<{ id: string } | null> {
  return db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: input.userId,
      type: input.type,
      payload: input.payload,
      createdAt: input.createdAt ?? TEST_TIMESTAMP,
      ...(input.dedupeKey === undefined ? {} : { dedupeKey: input.dedupeKey }),
    }),
  );
}

async function waitForSubscriber(channel: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const counts = (await publisher.pubsub("NUMSUB", channel)) as [string, number];
    if (Number(counts[1]) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for subscriber on ${channel}`);
}

afterAll(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  subscriber.disconnect();
  publisher.disconnect();
  await closeDb(db);
});

describe("insertNotification", () => {
  it("insertNotification returns null for a repeated dedupe key", async () => {
    const userId = await createTestUser("dedupe-user");
    const dedupeKey = "mtm:2030-01-07:S7FA:acc";
    const payload = { accountId: "acc", symbol: "S7FA", ratio: 0.85 };

    const first = await seedNotification({ userId, type: "margin_warning", payload, dedupeKey });
    const second = await seedNotification({ userId, type: "margin_warning", payload, dedupeKey });

    expect(first).toEqual({ id: expect.any(String) });
    expect(second).toBeNull();

    const rows = await db
      .selectFrom("notifications")
      .select(["id", "type", "dedupe_key"])
      .where("user_id", "=", userId)
      .execute();

    expect(rows).toHaveLength(EXPECTED_DUPLICATE_ROW_COUNT);
    expect(rows[0]).toEqual({ id: first?.id, type: "margin_warning", dedupe_key: dedupeKey });
  });

  it("insertNotification allows multiple rows when dedupeKey is omitted", async () => {
    const userId = await createTestUser("no-dedupe-user");
    const first = await seedNotification({ userId, type: "alert_fired", payload: { seq: 1 } });
    const second = await seedNotification({
      userId,
      type: "alert_fired",
      payload: { seq: 2 },
      createdAt: new Date("2030-01-07T08:05:00.000Z"),
    });

    expect(first).toEqual({ id: expect.any(String) });
    expect(second).toEqual({ id: expect.any(String) });
    expect(first?.id).not.toBe(second?.id);

    const rows = await db.selectFrom("notifications").select("id").where("user_id", "=", userId).execute();
    expect(rows).toHaveLength(EXPECTED_NULL_DEDUPE_ROW_COUNT);
  });
});

describe("publishNotification", () => {
  it("publishNotification publishes a notification user event on user:{userId}", async () => {
    const userId = await createTestUser("pubsub-user");
    const notificationId = "11111111-1111-4111-8111-111111111111";
    const channel = `user:${userId}`;

    const received = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for pubsub message")), WAIT_TIMEOUT_MS);
      subscriber.once("message", (_ch, message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });

    await subscriber.subscribe(channel);
    await waitForSubscriber(channel);
    await publishNotification(publisher, { userId, id: notificationId, type: "futures_settled" });

    const raw = await received;
    await subscriber.unsubscribe(channel);
    expect(JSON.parse(raw)).toEqual({ evt: "notification", id: notificationId, type: "futures_settled" });
  });
});
