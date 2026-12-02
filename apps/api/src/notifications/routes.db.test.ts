import type { NotificationType } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { insertNotification } from "@gemtrade/notification-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@notifications-api-test.example";
const BASE_TIME = new Date("2030-01-07T08:00:00.000Z");

const HTTP = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
} as const;

interface NotificationDto {
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
  readonly readAt: string | null;
}

interface NotificationListDto {
  readonly items: NotificationDto[];
  readonly nextCursor: string | null;
}

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

async function createUser(
  name: string,
  emailVerified: boolean,
): Promise<{ readonly userId: string; readonly cookie: string }> {
  const created = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "unused",
      nickname: name,
      terms_accepted_at: clock.now(),
      email_verified_at: emailVerified ? clock.now() : null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const token = `${name}-notif-session-token`;
  await db
    .insertInto("sessions")
    .values({
      user_id: created.id,
      token_hash: hashToken(token),
      last_seen_at: clock.now(),
      created_at: clock.now(),
      ip: "10.0.0.1",
    })
    .execute();
  return { userId: created.id, cookie: `gt_session=${token}` };
}

async function seedNotification(input: {
  readonly userId: string;
  readonly type: NotificationType;
  readonly seq: number;
  readonly createdAt: Date;
}): Promise<string> {
  const inserted = await db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: input.userId,
      type: input.type,
      payload: { seq: input.seq },
      createdAt: input.createdAt,
    }),
  );
  if (inserted === null) throw new Error("Expected notification insert to succeed.");
  return inserted.id;
}

async function getNotifications(path: string, cookie?: string) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (cookie !== undefined) headers["cookie"] = cookie;
  return app.inject({ method: "GET", url: `${API_PREFIX}${path}`, headers });
}

beforeAll(async () => {
  clock = new FakeClock(BASE_TIME);
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

afterAll(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await app.close();
  redis.disconnect();
  await closeDb(db);
});

describe("GET /api/v1/notifications ordering and isolation", () => {
  it("GET /notifications lists the caller's newest first and never another user's", async () => {
    const userA = await createUser("notif-user-a", true);
    const userB = await createUser("notif-user-b", true);
    const t1 = new Date("2030-01-07T08:00:00.000Z");
    const t2 = new Date("2030-01-07T09:00:00.000Z");
    const t3 = new Date("2030-01-07T10:00:00.000Z");

    const id1 = await seedNotification({ userId: userA.userId, type: "alert_fired", seq: 1, createdAt: t1 });
    const id2 = await seedNotification({ userId: userA.userId, type: "margin_warning", seq: 2, createdAt: t2 });
    const id3 = await seedNotification({ userId: userA.userId, type: "futures_settled", seq: 3, createdAt: t3 });
    const otherId = await seedNotification({
      userId: userB.userId,
      type: "alert_expired",
      seq: 99,
      createdAt: new Date("2030-01-07T11:00:00.000Z"),
    });

    const firstPage = await getNotifications("/notifications?limit=3", userA.cookie);
    expect(firstPage.statusCode).toBe(HTTP.ok);
    const body1 = firstPage.json<NotificationListDto>();
    expect(body1.items.map((item) => item.id)).toEqual([id3, id2, id1]);
    expect(body1.items.some((item) => item.id === otherId)).toBe(false);
    expect(body1.items[0]).toEqual({
      id: id3,
      type: "futures_settled",
      payload: { seq: 3 },
      createdAt: t3.toISOString(),
      readAt: null,
    });
    expect(body1.nextCursor).toBe(`${t1.toISOString()}|${id1}`);

    const secondPage = await getNotifications(
      `/notifications?limit=3&cursor=${encodeURIComponent(body1.nextCursor!)}`,
      userA.cookie,
    );
    expect(secondPage.statusCode).toBe(HTTP.ok);
    expect(secondPage.json<NotificationListDto>()).toEqual({ items: [], nextCursor: null });
  });
});

describe("GET /api/v1/notifications pagination and auth", () => {
  it("paginates with cursor and rejects invalid query parameters", async () => {
    const user = await createUser("notif-pager", true);
    const id1 = await seedNotification({
      userId: user.userId,
      type: "alert_fired",
      seq: 1,
      createdAt: new Date("2030-01-08T08:00:00.000Z"),
    });
    const id2 = await seedNotification({
      userId: user.userId,
      type: "alert_disabled",
      seq: 2,
      createdAt: new Date("2030-01-08T09:00:00.000Z"),
    });
    const id3 = await seedNotification({
      userId: user.userId,
      type: "margin_liquidation",
      seq: 3,
      createdAt: new Date("2030-01-08T10:00:00.000Z"),
    });

    const page1 = await getNotifications("/notifications?limit=2", user.cookie);
    const data1 = page1.json<NotificationListDto>();
    expect(data1.items.map((item) => item.id)).toEqual([id3, id2]);
    expect(data1.nextCursor).not.toBeNull();

    const page2 = await getNotifications(
      `/notifications?limit=2&cursor=${encodeURIComponent(data1.nextCursor!)}`,
      user.cookie,
    );
    expect(page2.json<NotificationListDto>()).toEqual({
      items: [expect.objectContaining({ id: id1 })],
      nextCursor: null,
    });

    const badCursor = await getNotifications("/notifications?cursor=not-a-cursor", user.cookie);
    expect(badCursor.statusCode).toBe(HTTP.badRequest);
    expect(badCursor.json()).toMatchObject({ code: "VALIDATION_FAILED" });

    const overLimit = await getNotifications("/notifications?limit=101", user.cookie);
    expect(overLimit.statusCode).toBe(HTTP.badRequest);
    expect(overLimit.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("rejects unauthenticated and unverified callers", async () => {
    const guest = await getNotifications("/notifications");
    expect(guest.statusCode).toBe(HTTP.unauthorized);
    expect(guest.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const unverified = await createUser("notif-unverified", false);
    const response = await getNotifications("/notifications", unverified.cookie);
    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });
});

describe("GET /api/v1/notifications tie-breaker", () => {
  it("breaks ties by id DESC when notifications share identical createdAt", async () => {
    const user = await createUser("notif-tie", true);
    const sameTime = new Date("2030-01-09T08:00:00.000Z");
    const idA = await seedNotification({ userId: user.userId, type: "alert_fired", seq: 1, createdAt: sameTime });
    const idB = await seedNotification({ userId: user.userId, type: "alert_fired", seq: 2, createdAt: sameTime });
    const expectedOrder = [idA, idB].sort().reverse();

    const page1 = await getNotifications("/notifications?limit=1", user.cookie);
    const data1 = page1.json<NotificationListDto>();
    expect(data1.items.map((item) => item.id)).toEqual([expectedOrder[0]]);
    expect(data1.nextCursor).toBe(`${sameTime.toISOString()}|${expectedOrder[0]}`);

    const page2 = await getNotifications(
      `/notifications?limit=1&cursor=${encodeURIComponent(data1.nextCursor!)}`,
      user.cookie,
    );
    const data2 = page2.json<NotificationListDto>();
    expect(data2.items.map((item) => item.id)).toEqual([expectedOrder[1]]);

    const page3 = await getNotifications(
      `/notifications?limit=1&cursor=${encodeURIComponent(data2.nextCursor!)}`,
      user.cookie,
    );
    expect(page3.json<NotificationListDto>()).toEqual({ items: [], nextCursor: null });
  });
});

describe("GET /api/v1/notifications default limit", () => {
  it("defaults limit to 20 when limit is omitted", async () => {
    const DEFAULT_LIMIT = 20;
    const TOTAL_ROWS = 21;
    const MINUTE_MS = 60_000;
    const user = await createUser("notif-default-limit", true);
    const startMs = new Date("2030-01-10T08:00:00.000Z").getTime();

    for (let index = 0; index < TOTAL_ROWS; index += 1) {
      await seedNotification({
        userId: user.userId,
        type: "alert_fired",
        seq: index,
        createdAt: new Date(startMs + index * MINUTE_MS),
      });
    }

    const page1 = await getNotifications("/notifications", user.cookie);
    const data1 = page1.json<NotificationListDto>();
    expect(data1.items).toHaveLength(DEFAULT_LIMIT);
    expect(data1.nextCursor).not.toBeNull();

    const page2 = await getNotifications(
      `/notifications?cursor=${encodeURIComponent(data1.nextCursor!)}`,
      user.cookie,
    );
    const data2 = page2.json<NotificationListDto>();
    expect(data2.items).toHaveLength(TOTAL_ROWS - DEFAULT_LIMIT);
    expect(data2.nextCursor).toBeNull();
  });
});
