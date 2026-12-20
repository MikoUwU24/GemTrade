import { describe, expect, it } from "vitest";

import {
  CATEGORY_OF,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  notificationCategorySchema,
  notificationChannelSchema,
  notificationSettingsSchema,
  notificationSettingsUpdateSchema,
  notificationTypeSchema,
  pushSubscribeRequestSchema,
  pushUnsubscribeRequestSchema,
  unreadCountSchema,
  type NotificationCategory,
  type NotificationChannel,
} from "./notifications.js";

const EXPECTED_CATEGORY_COUNT = 6;
const EXPECTED_CHANNEL_COUNT = 3;
const EXPECTED_TYPE_COUNT = 17;
const ZERO_UNREAD = 0;
const POSITIVE_UNREAD = 12;
const NEGATIVE_UNREAD = -1;
const FRACTIONAL_UNREAD = 1.5;

const ALL_TRUE_CHANNELS: Record<NotificationChannel, boolean> = {
  email: true,
  telegram: true,
  push: true,
};

const VALID_PREFERENCES: Record<NotificationCategory, Record<NotificationChannel, boolean>> = {
  alerts: { ...ALL_TRUE_CHANNELS },
  orders: { email: false, telegram: true, push: true },
  margin: { ...ALL_TRUE_CHANNELS },
  expiry: { email: true, telegram: false, push: false },
  system: { email: false, telegram: false, push: true },
  calendar: { ...ALL_TRUE_CHANNELS },
};

const VALID_QUIET = {
  enabled: true,
  start: "22:00",
  end: "07:00",
};

const VALID_CHANNELS = {
  email: { connected: true, verified: true },
  telegram: { connected: false },
  push: { connected: true },
};

describe("notification types and CATEGORY_OF", () => {
  it("includes order_filled, conditional_triggered, conditional_rejected, email_limit_reached, screen_changed, backtest_done, calendar_event, and market_degraded in NOTIFICATION_TYPES", () => {
    expect(NOTIFICATION_TYPES).toHaveLength(EXPECTED_TYPE_COUNT);
    expect(notificationTypeSchema.safeParse("order_filled").success).toBe(true);
    expect(notificationTypeSchema.safeParse("conditional_triggered").success).toBe(true);
    expect(notificationTypeSchema.safeParse("conditional_rejected").success).toBe(true);
    expect(notificationTypeSchema.safeParse("email_limit_reached").success).toBe(true);
    expect(notificationTypeSchema.safeParse("screen_changed").success).toBe(true);
    expect(notificationTypeSchema.safeParse("backtest_done").success).toBe(true);
    expect(notificationTypeSchema.safeParse("calendar_event").success).toBe(true);
    expect(notificationTypeSchema.safeParse("market_degraded").success).toBe(true);
  });

  it("maps every NOTIFICATION_TYPES member to a valid NotificationCategory per Ruling 1", () => {
    expect(NOTIFICATION_CATEGORIES).toHaveLength(EXPECTED_CATEGORY_COUNT);
    expect(NOTIFICATION_CHANNELS).toHaveLength(EXPECTED_CHANNEL_COUNT);

    for (const type of NOTIFICATION_TYPES) {
      const category = CATEGORY_OF[type];
      expect(notificationCategorySchema.safeParse(category).success).toBe(true);
    }

    expect(CATEGORY_OF.calendar_event).toBe("calendar");
    expect(CATEGORY_OF).toEqual({
      alert_fired: "alerts",
      alert_expired: "alerts",
      alert_disabled: "alerts",
      order_filled: "orders",
      conditional_triggered: "orders",
      conditional_rejected: "orders",
      margin_warning: "margin",
      margin_liquidation: "margin",
      futures_settled: "expiry",
      email_limit_reached: "system",
      screen_changed: "alerts",
      backtest_done: "system",
      calendar_event: "calendar",
      market_degraded: "orders",
      blog_moderated: "system",
      blog_comment: "system",
      blog_reply: "system",
    });
  });

  it("validates channels enum", () => {
    for (const channel of NOTIFICATION_CHANNELS) {
      expect(notificationChannelSchema.safeParse(channel).success).toBe(true);
    }
    expect(notificationChannelSchema.safeParse("sms").success).toBe(false);
  });
});

describe("notificationSettingsSchema", () => {
  it("accepts a complete valid settings payload", () => {
    const payload = {
      quiet: VALID_QUIET,
      channels: VALID_CHANNELS,
      preferences: VALID_PREFERENCES,
    };
    expect(notificationSettingsSchema.parse(payload)).toEqual(payload);
  });

  it("accepts boundary HH:mm values 00:00 and 23:59", () => {
    const payload = {
      quiet: { enabled: false, start: "00:00", end: "23:59" },
      channels: VALID_CHANNELS,
      preferences: VALID_PREFERENCES,
    };
    expect(notificationSettingsSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects invalid quiet hours times such as 25:00, 24:00, 12:60, and 7:00", () => {
    for (const badTime of ["25:00", "24:00", "12:60", "7:00", "12:00:00", "ab:cd", ""]) {
      expect(
        notificationSettingsSchema.safeParse({
          quiet: { ...VALID_QUIET, start: badTime },
          channels: VALID_CHANNELS,
          preferences: VALID_PREFERENCES,
        }).success,
      ).toBe(false);
      expect(
        notificationSettingsSchema.safeParse({
          quiet: { ...VALID_QUIET, end: badTime },
          channels: VALID_CHANNELS,
          preferences: VALID_PREFERENCES,
        }).success,
      ).toBe(false);
    }
  });
});

describe("notificationSettingsUpdateSchema", () => {
  it("accepts valid quiet + preferences without channels", () => {
    const payload = { quiet: VALID_QUIET, preferences: VALID_PREFERENCES };
    expect(notificationSettingsUpdateSchema.parse(payload)).toEqual(payload);
  });

  it("rejects channels field and invalid quiet start time 25:00", () => {
    const withChannels = {
      quiet: VALID_QUIET,
      channels: VALID_CHANNELS,
      preferences: VALID_PREFERENCES,
    };
    const badStart = { quiet: { ...VALID_QUIET, start: "25:00" }, preferences: VALID_PREFERENCES };
    expect(notificationSettingsUpdateSchema.safeParse(withChannels).success).toBe(false);
    expect(notificationSettingsUpdateSchema.safeParse(badStart).success).toBe(false);
  });

  it("rejects unknown category or unknown channel in preferences", () => {
    const unknownCategory = {
      quiet: VALID_QUIET,
      preferences: { ...VALID_PREFERENCES, unknown_cat: { ...ALL_TRUE_CHANNELS } },
    };
    const unknownChannel = {
      quiet: VALID_QUIET,
      preferences: { ...VALID_PREFERENCES, alerts: { ...ALL_TRUE_CHANNELS, sms: true } },
    };
    expect(notificationSettingsUpdateSchema.safeParse(unknownCategory).success).toBe(false);
    expect(notificationSettingsUpdateSchema.safeParse(unknownChannel).success).toBe(false);
  });

  it("rejects missing category or missing channel in preferences", () => {
    const missingCategory = Object.fromEntries(
      Object.entries(VALID_PREFERENCES).filter(([category]) => category !== "system"),
    );
    const missingChannel = {
      ...VALID_PREFERENCES,
      alerts: { email: true, telegram: true },
    };
    expect(
      notificationSettingsUpdateSchema.safeParse({
        quiet: VALID_QUIET,
        preferences: missingCategory,
      }).success,
    ).toBe(false);
    expect(
      notificationSettingsUpdateSchema.safeParse({
        quiet: VALID_QUIET,
        preferences: missingChannel,
      }).success,
    ).toBe(false);
  });
});

describe("unreadCountSchema", () => {
  it("accepts non-negative integers and rejects negative or non-integer counts", () => {
    expect(unreadCountSchema.parse({ count: ZERO_UNREAD })).toEqual({ count: ZERO_UNREAD });
    expect(unreadCountSchema.parse({ count: POSITIVE_UNREAD })).toEqual({
      count: POSITIVE_UNREAD,
    });
    expect(unreadCountSchema.safeParse({ count: NEGATIVE_UNREAD }).success).toBe(false);
    expect(unreadCountSchema.safeParse({ count: FRACTIONAL_UNREAD }).success).toBe(false);
  });
});

describe("push subscription schemas (HTTPS-only endpoint)", () => {
  const validKeys = { p256dh: "test-p256dh-key", auth: "test-auth-key" };
  const httpsEndpoint = "https://fcm.googleapis.com/fcm/send/sample-token";
  const httpEndpoint = "http://127.0.0.1:8091/push";

  it("accepts https push endpoints and rejects http endpoints", () => {
    expect(
      pushSubscribeRequestSchema.safeParse({ endpoint: httpsEndpoint, keys: validKeys }).success,
    ).toBe(true);
    expect(
      pushSubscribeRequestSchema.safeParse({ endpoint: httpEndpoint, keys: validKeys }).success,
    ).toBe(false);

    expect(pushUnsubscribeRequestSchema.safeParse({ endpoint: httpsEndpoint }).success).toBe(true);
    expect(pushUnsubscribeRequestSchema.safeParse({ endpoint: httpEndpoint }).success).toBe(false);
    expect(pushUnsubscribeRequestSchema.safeParse({}).success).toBe(true);
  });
});
