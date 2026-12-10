import type {
  NotificationCategory,
  NotificationChannel,
  NotificationSettings,
  NotificationType,
  PushKeyResponse,
  TelegramLinkResponse,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { insertNotification, signUnsubscribe } from "@gemtrade/notification-store";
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
const TEST_LINK_SECRET = "test-notify-link-secret-with-at-least-32-chars";

const HTTP = {
  ok: 200,
  created: 201,
  noContent: 204,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  unprocessable: 422,
} as const;

const COUNT_ZERO = 0;
const COUNT_ONE = 1;
const COUNT_TWO = 2;
const TEN_MINUTES_MS = 600_000;
const TEST_TELEGRAM_BOT_USERNAME = "GemTradeTestBot";
const TEST_TELEGRAM_CHAT_ID = 888_001_001;
const UNREAD_COUNT_PATH = "/notifications/unread-count";
const SETTINGS_PATH = "/notification-settings";
const TELEGRAM_LINK_PATH = "/notification-channels/telegram/link";
const TELEGRAM_CHANNEL_PATH = "/notification-channels/telegram";
const PUSH_KEY_PATH = "/notification-channels/push/key";
const PUSH_CHANNEL_PATH = "/notification-channels/push";
const TEST_VAPID_PUBLIC_KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const PUSH_ENDPOINT_A = "https://push.example.test/api-sub-a";
const PUSH_ENDPOINT_B = "https://push.example.test/api-sub-b";
const PUSH_P256DH = "test-push-p256dh-key-fixture";
const PUSH_AUTH = "test-push-auth-fixture";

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

async function requestApi(input: {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly cookie?: string;
  readonly payload?: Record<string, unknown>;
  readonly omitOrigin?: boolean;
  readonly targetApp?: FastifyInstance;
}) {
  const headers: Record<string, string> = {};
  if (!input.omitOrigin) headers["origin"] = APP_ORIGIN;
  if (input.cookie !== undefined) headers["cookie"] = input.cookie;
  const instance = input.targetApp ?? app;
  return instance.inject({
    method: input.method,
    url: `${API_PREFIX}${input.path}`,
    headers,
    ...(input.payload === undefined ? {} : { payload: input.payload }),
  });
}

function buildPreferences(
  values: Record<NotificationChannel, boolean>,
): Record<NotificationCategory, Record<NotificationChannel, boolean>> {
  return {
    alerts: { ...values },
    orders: { ...values },
    margin: { ...values },
    expiry: { ...values },
    system: { ...values },
    // BR-129: calendar stays off on every channel unless opted in.
    calendar: { email: false, push: false, telegram: false },
  };
}

function flipLastChar(token: string): string {
  const last = token.at(-1);
  return `${token.slice(0, -1)}${last === "a" ? "b" : "a"}`;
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
    notifyLinkSecret: TEST_LINK_SECRET,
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

describe("Notification read-state endpoints", () => {
  it("counts unread, marks own read, refuses another user's with 404, and marks all read", async () => {
    const userA = await createUser("notif-read-a", true);
    const userB = await createUser("notif-read-b", true);
    const idA1 = await seedNotification({ userId: userA.userId, type: "alert_fired", seq: 1, createdAt: BASE_TIME });
    await seedNotification({ userId: userA.userId, type: "order_filled", seq: 2, createdAt: BASE_TIME });
    const idB1 = await seedNotification({ userId: userB.userId, type: "margin_warning", seq: 3, createdAt: BASE_TIME });

    const initialCount = await requestApi({ method: "GET", path: UNREAD_COUNT_PATH, cookie: userA.cookie });
    expect(initialCount.statusCode).toBe(HTTP.ok);
    expect(initialCount.json()).toEqual({ count: COUNT_TWO });

    // Marking another user's notification returns 404 and leaves it unread.
    const crossRead = await requestApi({ method: "POST", path: `/notifications/${idB1}/read`, cookie: userA.cookie });
    expect(crossRead.statusCode).toBe(HTTP.notFound);
    expect(crossRead.json()).toMatchObject({ code: "NOT_FOUND" });
    const bCountAfterCross = await requestApi({ method: "GET", path: UNREAD_COUNT_PATH, cookie: userB.cookie });
    expect(bCountAfterCross.json()).toEqual({ count: COUNT_ONE });

    // Marking own notification returns 204 and decrements unread count.
    const ownRead = await requestApi({ method: "POST", path: `/notifications/${idA1}/read`, cookie: userA.cookie });
    expect(ownRead.statusCode).toBe(HTTP.noContent);
    const afterOwn = await requestApi({ method: "GET", path: UNREAD_COUNT_PATH, cookie: userA.cookie });
    expect(afterOwn.json()).toEqual({ count: COUNT_ONE });

    // Mark all read clears remaining unread for userA only.
    const readAll = await requestApi({ method: "POST", path: "/notifications/read-all", cookie: userA.cookie });
    expect(readAll.statusCode).toBe(HTTP.ok);
    expect(readAll.json()).toEqual({ updated: COUNT_ONE });
    const afterAll = await requestApi({ method: "GET", path: UNREAD_COUNT_PATH, cookie: userA.cookie });
    expect(afterAll.json()).toEqual({ count: COUNT_ZERO });
    const bCountStillOne = await requestApi({ method: "GET", path: UNREAD_COUNT_PATH, cookie: userB.cookie });
    expect(bCountStillOne.json()).toEqual({ count: COUNT_ONE });
  });
});

describe("Notification settings for unverified user (Ruling 2)", () => {
  it("returns Ruling 2 defaults for an unverified user and rejects enabling email with 422", async () => {
    const unverified = await createUser("notif-settings-unv", false);
    const response = await requestApi({ method: "GET", path: SETTINGS_PATH, cookie: unverified.cookie });
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json<NotificationSettings>()).toEqual({
      quiet: { enabled: true, start: "22:00", end: "07:00" },
      channels: {
        email: { connected: true, verified: false },
        telegram: { connected: false, available: false },
        push: { connected: false, available: false },
      },
      preferences: buildPreferences({ email: false, telegram: false, push: false }),
    });

    const badPrefs = buildPreferences({ email: false, telegram: false, push: false });
    badPrefs.alerts.email = true;
    const putEmail = await requestApi({
      method: "PUT",
      path: SETTINGS_PATH,
      cookie: unverified.cookie,
      payload: { quiet: { enabled: true, start: "22:00", end: "07:00" }, preferences: badPrefs },
    });
    expect(putEmail.statusCode).toBe(HTTP.unprocessable);
    expect(putEmail.headers["content-type"]).toContain("application/problem+json");
  });
});

describe("Notification settings for verified user (Ruling 2)", () => {
  it("rejects enabling disconnected telegram/push with 422 and saves valid updates", async () => {
    const verified = await createUser("notif-settings-ver", true);
    const tgPrefs = buildPreferences({ email: true, telegram: false, push: false });
    tgPrefs.alerts.telegram = true;
    const putTg = await requestApi({
      method: "PUT",
      path: SETTINGS_PATH,
      cookie: verified.cookie,
      payload: { quiet: { enabled: true, start: "22:00", end: "07:00" }, preferences: tgPrefs },
    });
    expect(putTg.statusCode).toBe(HTTP.unprocessable);
    expect(putTg.headers["content-type"]).toContain("application/problem+json");

    const validPrefs = buildPreferences({ email: true, telegram: false, push: false });
    validPrefs.orders.email = false;
    const putOk = await requestApi({
      method: "PUT",
      path: SETTINGS_PATH,
      cookie: verified.cookie,
      payload: { quiet: { enabled: false, start: "23:00", end: "06:30" }, preferences: validPrefs },
    });
    expect(putOk.statusCode).toBe(HTTP.ok);
    const updated = putOk.json<NotificationSettings>();
    expect(updated.quiet).toEqual({ enabled: false, start: "23:00", end: "06:30" });
    expect(updated.preferences.orders.email).toBe(false);
    expect(updated.preferences.alerts.email).toBe(true);
  });
});

describe("GET /api/v1/notifications/unsubscribe (public, Ruling 8)", () => {
  it("rejects tampered tokens with 400 without changing settings and disables email on valid token", async () => {
    const user = await createUser("notif-unsub-api", true);
    const token = signUnsubscribe(TEST_LINK_SECRET, { userId: user.userId, category: "alerts" });

    // Tampered single character -> 400 and preferences unchanged.
    const tampered = await requestApi({
      method: "GET",
      path: `/notifications/unsubscribe?token=${encodeURIComponent(flipLastChar(token))}`,
      omitOrigin: true,
    });
    expect(tampered.statusCode).toBe(HTTP.badRequest);
    const beforeValid = await requestApi({ method: "GET", path: SETTINGS_PATH, cookie: user.cookie });
    expect(beforeValid.json<NotificationSettings>().preferences.alerts.email).toBe(true);

    // Valid token -> 200 Vietnamese HTML and email for alerts disabled, others unchanged.
    const valid = await requestApi({
      method: "GET",
      path: `/notifications/unsubscribe?token=${encodeURIComponent(token)}`,
      omitOrigin: true,
    });
    expect(valid.statusCode).toBe(HTTP.ok);
    expect(valid.headers["content-type"]).toContain("text/html");
    expect(valid.body).toContain("GemTrade");

    const afterValid = await requestApi({ method: "GET", path: SETTINGS_PATH, cookie: user.cookie });
    const settings = afterValid.json<NotificationSettings>();
    expect(settings.preferences.alerts.email).toBe(false);
    expect(settings.preferences.orders.email).toBe(true);
  });
});

async function buildTelegramApp(): Promise<FastifyInstance> {
  const instance = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    appOrigin: APP_ORIGIN,
    notifyLinkSecret: TEST_LINK_SECRET,
    telegramBotUsername: TEST_TELEGRAM_BOT_USERNAME,
  });
  await instance.ready();
  return instance;
}

describe("Telegram channel routes disabled (F-13)", () => {
  it("returns 422 on POST /notification-channels/telegram/link when TELEGRAM_BOT_USERNAME is unset", async () => {
    const user = await createUser("notif-tg-disabled", true);
    const response = await requestApi({
      method: "POST",
      path: TELEGRAM_LINK_PATH,
      cookie: user.cookie,
    });
    expect(response.statusCode).toBe(HTTP.unprocessable);
    expect(response.headers["content-type"]).toContain("application/problem+json");
  });
});

describe("Telegram channel link route (F-13)", () => {
  it("creates a 10-minute one-time link and exposes channels.telegram.available=true", async () => {
    const appWithTelegram = await buildTelegramApp();
    try {
      const user = await createUser("notif-tg-link", true);
      const settingsResponse = await requestApi({
        method: "GET",
        path: SETTINGS_PATH,
        cookie: user.cookie,
        targetApp: appWithTelegram,
      });
      expect(settingsResponse.statusCode).toBe(HTTP.ok);
      expect(settingsResponse.json<NotificationSettings>().channels.telegram).toEqual({
        connected: false,
        available: true,
      });

      const linkResponse = await requestApi({
        method: "POST",
        path: TELEGRAM_LINK_PATH,
        cookie: user.cookie,
        targetApp: appWithTelegram,
      });
      expect(linkResponse.statusCode).toBe(HTTP.created);
      const body = linkResponse.json<TelegramLinkResponse>();
      const parsedUrl = new URL(body.url);
      expect(parsedUrl.origin).toBe("https://t.me");
      expect(parsedUrl.pathname).toBe(`/${TEST_TELEGRAM_BOT_USERNAME}`);
      const code = parsedUrl.searchParams.get("start");
      expect(code).not.toBeNull();
      expect(new Date(body.expiresAt).getTime()).toBe(clock.now().getTime() + TEN_MINUTES_MS);

      const dbLink = await db
        .selectFrom("telegram_links")
        .select(["user_id", "expires_at"])
        .where("code", "=", code ?? "")
        .executeTakeFirst();
      expect(dbLink?.user_id).toBe(user.userId);
    } finally {
      await appWithTelegram.close();
    }
  });
});

describe("Telegram channel unlink route (F-13)", () => {
  it("unlinks telegram_chats via DELETE /notification-channels/telegram", async () => {
    const appWithTelegram = await buildTelegramApp();
    try {
      const user = await createUser("notif-tg-delete", true);
      await db
        .insertInto("telegram_chats")
        .values({ user_id: user.userId, chat_id: TEST_TELEGRAM_CHAT_ID, linked_at: clock.now() })
        .execute();

      const deleteResponse = await requestApi({
        method: "DELETE",
        path: TELEGRAM_CHANNEL_PATH,
        cookie: user.cookie,
        targetApp: appWithTelegram,
      });
      expect(deleteResponse.statusCode).toBe(HTTP.noContent);

      const chatAfterDelete = await db
        .selectFrom("telegram_chats")
        .select("chat_id")
        .where("user_id", "=", user.userId)
        .executeTakeFirst();
      expect(chatAfterDelete).toBeUndefined();
    } finally {
      await appWithTelegram.close();
    }
  });
});

async function buildPushApp(): Promise<FastifyInstance> {
  const instance = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: () => clock.now(),
    appOrigin: APP_ORIGIN,
    notifyLinkSecret: TEST_LINK_SECRET,
    vapidPublicKey: TEST_VAPID_PUBLIC_KEY,
  });
  await instance.ready();
  return instance;
}

describe("Web Push channel key route (F-13)", () => {
  it("returns 422 when VAPID_PUBLIC_KEY is unset and 200 with publicKey when set", async () => {
    const user = await createUser("notif-push-key", true);
    const disabledResponse = await requestApi({
      method: "GET",
      path: PUSH_KEY_PATH,
      cookie: user.cookie,
    });
    expect(disabledResponse.statusCode).toBe(HTTP.unprocessable);
    expect(disabledResponse.headers["content-type"]).toContain("application/problem+json");

    const appWithPush = await buildPushApp();
    try {
      const settingsResponse = await requestApi({
        method: "GET",
        path: SETTINGS_PATH,
        cookie: user.cookie,
        targetApp: appWithPush,
      });
      expect(settingsResponse.statusCode).toBe(HTTP.ok);
      expect(settingsResponse.json<NotificationSettings>().channels.push).toEqual({
        connected: false,
        available: true,
      });

      const keyResponse = await requestApi({
        method: "GET",
        path: PUSH_KEY_PATH,
        cookie: user.cookie,
        targetApp: appWithPush,
      });
      expect(keyResponse.statusCode).toBe(HTTP.ok);
      expect(keyResponse.json<PushKeyResponse>()).toEqual({ publicKey: TEST_VAPID_PUBLIC_KEY });
    } finally {
      await appWithPush.close();
    }
  });
});

async function subscribePushEndpoint(
  targetApp: FastifyInstance,
  cookie: string,
  endpoint: string,
) {
  return requestApi({
    method: "POST",
    path: PUSH_CHANNEL_PATH,
    cookie,
    payload: { endpoint, keys: { p256dh: PUSH_P256DH, auth: PUSH_AUTH } },
    targetApp,
  });
}

async function listPushEndpoints(userId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("push_subscriptions")
    .select("endpoint")
    .where("user_id", "=", userId)
    .execute();
  return rows.map((row) => row.endpoint);
}

describe("Web Push subscription routes (F-13)", () => {
  it("saves via POST, deletes single endpoint or all subscriptions via DELETE", async () => {
    const appWithPush = await buildPushApp();
    try {
      const user = await createUser("notif-push-subs", true);

      expect((await subscribePushEndpoint(appWithPush, user.cookie, PUSH_ENDPOINT_A)).statusCode).toBe(HTTP.noContent);
      expect((await subscribePushEndpoint(appWithPush, user.cookie, PUSH_ENDPOINT_B)).statusCode).toBe(HTTP.noContent);

      const settingsConnected = await requestApi({
        method: "GET",
        path: SETTINGS_PATH,
        cookie: user.cookie,
        targetApp: appWithPush,
      });
      expect(settingsConnected.json<NotificationSettings>().channels.push.connected).toBe(true);

      const deleteOne = await requestApi({
        method: "DELETE",
        path: PUSH_CHANNEL_PATH,
        cookie: user.cookie,
        payload: { endpoint: PUSH_ENDPOINT_A },
        targetApp: appWithPush,
      });
      expect(deleteOne.statusCode).toBe(HTTP.noContent);
      expect(await listPushEndpoints(user.userId)).toEqual([PUSH_ENDPOINT_B]);

      const deleteAll = await requestApi({
        method: "DELETE",
        path: PUSH_CHANNEL_PATH,
        cookie: user.cookie,
        targetApp: appWithPush,
      });
      expect(deleteAll.statusCode).toBe(HTTP.noContent);
      expect(await listPushEndpoints(user.userId)).toHaveLength(COUNT_ZERO);
    } finally {
      await appWithPush.close();
    }
  });
});
