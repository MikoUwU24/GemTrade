import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, describe, expect, it } from "vitest";

import { countUnread, insertNotification, markAllRead, markRead } from "./index.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const EMAIL_DOMAIN = "@notif-readstate-test.example";
const T0 = new Date("2030-01-12T08:00:00.000Z");
const T1 = new Date("2030-01-12T09:00:00.000Z");
const T2 = new Date("2030-01-12T10:00:00.000Z");
const UNKNOWN_ID = "99999999-9999-4999-8999-999999999999";

const COUNT_ZERO = 0;
const COUNT_ONE = 1;
const COUNT_TWO = 2;

const db = createDb(TEST_DATABASE_URL);

async function createTestUser(name: string): Promise<string> {
  const row = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "test-hash",
      nickname: name,
      email_verified_at: T0,
      terms_accepted_at: T0,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function seedNotification(userId: string, seq: number): Promise<string> {
  const row = await db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId,
      type: "alert_fired",
      payload: { seq },
      createdAt: T0,
    }),
  );
  if (row === null) throw new Error("Expected insertNotification to succeed.");
  return row.id;
}

afterAll(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await closeDb(db);
});

describe("read-state store", () => {
  it("counts unread notifications and marks a single notification read idempotently", async () => {
    const ownerId = await createTestUser("read-owner");
    const otherId = await createTestUser("read-other");

    const id1 = await seedNotification(ownerId, COUNT_ONE);
    await seedNotification(ownerId, COUNT_TWO);
    const otherNotifId = await seedNotification(otherId, COUNT_ONE);

    expect(await countUnread(db, ownerId)).toBe(COUNT_TWO);

    // Marking another user's notification returns false and leaves it unread.
    expect(await markRead(db, { userId: ownerId, id: otherNotifId, now: T1 })).toBe(false);
    expect(await markRead(db, { userId: ownerId, id: UNKNOWN_ID, now: T1 })).toBe(false);
    expect(await countUnread(db, otherId)).toBe(COUNT_ONE);

    // Marking own notification sets read_at and is idempotent on repeat.
    expect(await markRead(db, { userId: ownerId, id: id1, now: T1 })).toBe(true);
    expect(await markRead(db, { userId: ownerId, id: id1, now: T2 })).toBe(true);
    expect(await countUnread(db, ownerId)).toBe(COUNT_ONE);

    const row = await db
      .selectFrom("notifications")
      .select("read_at")
      .where("id", "=", id1)
      .executeTakeFirstOrThrow();
    expect(row.read_at?.toISOString()).toBe(T1.toISOString());
  });

  it("markAllRead marks only the target user's unread notifications", async () => {
    const userA = await createTestUser("readall-a");
    const userB = await createTestUser("readall-b");

    await seedNotification(userA, COUNT_ONE);
    await seedNotification(userA, COUNT_TWO);
    await seedNotification(userB, COUNT_ONE);

    const updated = await markAllRead(db, { userId: userA, now: T1 });
    expect(updated).toBe(COUNT_TWO);
    expect(await countUnread(db, userA)).toBe(COUNT_ZERO);
    expect(await countUnread(db, userB)).toBe(COUNT_ONE);

    // Calling markAllRead again updates 0 rows.
    expect(await markAllRead(db, { userId: userA, now: T2 })).toBe(COUNT_ZERO);
  });
});
