import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationChannel,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, describe, expect, it } from "vitest";

import { ChannelUnavailableError, disableEmailCategory, loadSettings, saveSettings } from "./index.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const EMAIL_DOMAIN = "@notif-settings-test.example";
const BASE_TIME = new Date("2030-01-13T08:00:00.000Z");
const TEST_CHAT_ID = 9_876_543_210;
const EXPECTED_OVERRIDE_COUNT = 1;
const EXPECTED_ZERO_OVERRIDES = 0;

const db = createDb(TEST_DATABASE_URL);

function buildPreferences(
  values: Record<NotificationChannel, boolean>,
): Record<NotificationCategory, Record<NotificationChannel, boolean>> {
  return {
    alerts: { ...values },
    orders: { ...values },
    margin: { ...values },
    expiry: { ...values },
    system: { ...values },
    // BR-129: reminders are opt-in on every channel, whatever is connected.
    calendar: { email: false, telegram: false, push: false },
  };
}

async function createTestUser(name: string, verified: boolean): Promise<string> {
  const row = await db
    .insertInto("users")
    .values({
      email: `${name}${EMAIL_DOMAIN}`,
      password_hash: "test-hash",
      nickname: name,
      email_verified_at: verified ? BASE_TIME : null,
      terms_accepted_at: BASE_TIME,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

afterAll(async () => {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await closeDb(db);
});

describe("notification settings defaults (Ruling 2)", () => {
  it("computes Ruling 2 defaults for an unverified user with no connected channels", async () => {
    const userId = await createTestUser("settings-unverified", false);
    const settings = await loadSettings(db, userId);

    expect(settings).toEqual({
      quiet: { enabled: true, start: "22:00", end: "07:00" },
      channels: {
        email: { connected: true, verified: false },
        telegram: { connected: false },
        push: { connected: false },
      },
      preferences: buildPreferences({ email: false, telegram: false, push: false }),
    });
  });

  it("computes Ruling 2 defaults for a verified user with telegram and push connected", async () => {
    const userId = await createTestUser("settings-connected", true);
    await db.insertInto("telegram_chats").values({ user_id: userId, chat_id: TEST_CHAT_ID }).execute();
    await db
      .insertInto("push_subscriptions")
      .values({
        user_id: userId,
        endpoint: "https://push.example/sub/settings-connected",
        p256dh: "p256dh-key",
        auth: "auth-key",
      })
      .execute();

    const settings = await loadSettings(db, userId);
    expect(settings).toEqual({
      quiet: { enabled: true, start: "22:00", end: "07:00" },
      channels: {
        email: { connected: true, verified: true },
        telegram: { connected: true },
        push: { connected: true },
      },
      preferences: buildPreferences({ email: true, telegram: true, push: true }),
    });
  });
});

describe("notification settings persistence and overrides", () => {
  it("stores only overrides differing from defaults and deletes rows when reverted", async () => {
    const userId = await createTestUser("settings-overrides", true);
    const prefs = buildPreferences({ email: true, telegram: false, push: false });
    prefs.alerts.email = false;

    const saved = await saveSettings(db, {
      userId,
      update: { quiet: { enabled: false, start: "23:30", end: "06:15" }, preferences: prefs },
      now: BASE_TIME,
    });
    expect(saved.quiet).toEqual({ enabled: false, start: "23:30", end: "06:15" });
    expect(saved.preferences.alerts.email).toBe(false);

    const overrideRows = await db
      .selectFrom("notification_preferences")
      .select(["category", "channel", "enabled"])
      .where("user_id", "=", userId)
      .execute();
    expect(overrideRows).toEqual([{ category: "alerts", channel: "email", enabled: false }]);
    expect(overrideRows).toHaveLength(EXPECTED_OVERRIDE_COUNT);

    // Reload normalizes Postgres time values to HH:MM.
    const reloaded = await loadSettings(db, userId);
    expect(reloaded.quiet).toEqual({ enabled: false, start: "23:30", end: "06:15" });
    expect(reloaded.preferences.alerts.email).toBe(false);

    // Reverting to default deletes the override row.
    prefs.alerts.email = true;
    await saveSettings(db, {
      userId,
      update: { quiet: { enabled: false, start: "23:30", end: "06:15" }, preferences: prefs },
      now: BASE_TIME,
    });
    const afterRevert = await db
      .selectFrom("notification_preferences")
      .select("category")
      .where("user_id", "=", userId)
      .execute();
    expect(afterRevert).toHaveLength(EXPECTED_ZERO_OVERRIDES);
  });
});

describe("calendar category is opt-in (BR-129)", () => {
  it("keeps calendar off for a connected user while orders stay on, and an opt-in row turns it on", async () => {
    const userId = await createTestUser("settings-calendar", true);
    await db.insertInto("telegram_chats").values({ user_id: userId, chat_id: TEST_CHAT_ID + 1 }).execute();

    const defaults = await loadSettings(db, userId);
    expect(defaults.preferences.calendar).toEqual({ email: false, telegram: false, push: false });
    expect(defaults.preferences.orders).toEqual({ email: true, telegram: true, push: false });

    const prefs = buildPreferences({ email: true, telegram: true, push: false });
    prefs.calendar.telegram = true;
    const saved = await saveSettings(db, { userId, update: { quiet: defaults.quiet, preferences: prefs }, now: BASE_TIME });

    expect(saved.preferences.calendar).toEqual({ email: false, telegram: true, push: false });
    const rows = await db
      .selectFrom("notification_preferences")
      .select(["category", "channel", "enabled"])
      .where("user_id", "=", userId)
      .execute();
    expect(rows).toEqual([{ category: "calendar", channel: "telegram", enabled: true }]);
  });
});

describe("notification settings validation and unsubscribe", () => {
  it("rejects enabling disconnected telegram/push or unverified email with ChannelUnavailableError", async () => {
    const verifiedUser = await createTestUser("settings-reject-tg", true);
    const tgPrefs = buildPreferences({ email: true, telegram: false, push: false });
    tgPrefs.orders.telegram = true;
    await expect(
      saveSettings(db, {
        userId: verifiedUser,
        update: { quiet: { enabled: true, start: "22:00", end: "07:00" }, preferences: tgPrefs },
      }),
    ).rejects.toBeInstanceOf(ChannelUnavailableError);

    const pushPrefs = buildPreferences({ email: true, telegram: false, push: false });
    pushPrefs.margin.push = true;
    await expect(
      saveSettings(db, {
        userId: verifiedUser,
        update: { quiet: { enabled: true, start: "22:00", end: "07:00" }, preferences: pushPrefs },
      }),
    ).rejects.toBeInstanceOf(ChannelUnavailableError);

    const unverifiedUser = await createTestUser("settings-reject-email", false);
    const emailPrefs = buildPreferences({ email: false, telegram: false, push: false });
    emailPrefs.alerts.email = true;
    await expect(
      saveSettings(db, {
        userId: unverifiedUser,
        update: { quiet: { enabled: true, start: "22:00", end: "07:00" }, preferences: emailPrefs },
      }),
    ).rejects.toBeInstanceOf(ChannelUnavailableError);
  });

  it("disableEmailCategory persists email=false for the target category only", async () => {
    const userId = await createTestUser("settings-unsub", true);
    await disableEmailCategory(db, { userId, category: "expiry" });

    const loaded = await loadSettings(db, userId);
    for (const category of NOTIFICATION_CATEGORIES) {
      // calendar is off by default (BR-129), so only expiry changes.
      expect(loaded.preferences[category].email).toBe(category !== "expiry" && category !== "calendar");
    }
  });
});
