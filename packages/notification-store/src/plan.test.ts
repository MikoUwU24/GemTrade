import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationSettings,
} from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { nextQuietEnd, planDeliveries, type PlanInput, type QuietHours } from "./index.js";

const EMAIL_DELAY_MS = 60_000;
const ZERO_EMAILS_SENT = 0;
const BELOW_CAP_EMAILS_SENT = 19;
const AT_CAP_EMAILS_SENT = 20;

const OVERNIGHT_QUIET: QuietHours = { enabled: true, start: "22:00", end: "07:00" };
const LATE_NIGHT_QUIET: QuietHours = { enabled: true, start: "23:00", end: "01:00" };
const SAME_DAY_QUIET: QuietHours = { enabled: true, start: "12:00", end: "14:00" };
const DISABLED_QUIET: QuietHours = { enabled: false, start: "22:00", end: "07:00" };
const EQUAL_BOUNDARY_QUIET: QuietHours = { enabled: true, start: "22:00", end: "22:00" };

// VN time is fixed UTC+7 (Asia/Ho_Chi_Minh, no DST).
const VN_2026_05_10_11_59 = new Date("2026-05-10T04:59:00.000Z");
const VN_2026_05_10_12_30 = new Date("2026-05-10T05:30:00.000Z");
const VN_2026_05_10_14_00 = new Date("2026-05-10T07:00:00.000Z");
const VN_2026_05_10_21_59 = new Date("2026-05-10T14:59:00.000Z");
const VN_2026_05_10_22_30 = new Date("2026-05-10T15:30:00.000Z");
const VN_2026_05_10_23_30 = new Date("2026-05-10T16:30:00.000Z");
const VN_2026_05_11_00_30 = new Date("2026-05-10T17:30:00.000Z");
const VN_2026_05_11_01_00 = new Date("2026-05-10T18:00:00.000Z");
const VN_2026_05_11_07_00 = new Date("2026-05-11T00:00:00.000Z");

interface SettingsOverrides {
  readonly quiet?: QuietHours;
  readonly emailVerified?: boolean;
  readonly telegramConnected?: boolean;
  readonly pushConnected?: boolean;
  readonly disableChannel?: {
    readonly category: NotificationCategory;
    readonly channel: NotificationChannel;
  };
}

function buildSettings(overrides: SettingsOverrides = {}): NotificationSettings {
  const emailVerified = overrides.emailVerified ?? true;
  const telegramConnected = overrides.telegramConnected ?? true;
  const pushConnected = overrides.pushConnected ?? true;

  const preferences = {} as Record<NotificationCategory, Record<NotificationChannel, boolean>>;
  for (const category of NOTIFICATION_CATEGORIES) {
    preferences[category] = {
      email: true,
      telegram: true,
      push: true,
    };
  }
  if (overrides.disableChannel !== undefined) {
    preferences[overrides.disableChannel.category][overrides.disableChannel.channel] = false;
  }

  return {
    quiet: overrides.quiet ?? OVERNIGHT_QUIET,
    channels: {
      email: { connected: true, verified: emailVerified },
      telegram: { connected: telegramConnected },
      push: { connected: pushConnected },
    },
    preferences,
  };
}

function makeInput(
  overrides: Partial<PlanInput> & { readonly type?: PlanInput["notification"]["type"] } = {},
): PlanInput {
  const now = overrides.now ?? VN_2026_05_10_22_30;
  return {
    notification: overrides.notification ?? {
      type: overrides.type ?? "alert_fired",
      createdAt: now,
    },
    settings: overrides.settings ?? buildSettings(),
    emailsSentToday: overrides.emailsSentToday ?? ZERO_EMAILS_SENT,
    now,
  };
}

describe("nextQuietEnd", () => {
  it("returns null when quiet hours are disabled or start equals end", () => {
    expect(nextQuietEnd(VN_2026_05_10_22_30, DISABLED_QUIET)).toBeNull();
    expect(nextQuietEnd(VN_2026_05_10_22_30, EQUAL_BOUNDARY_QUIET)).toBeNull();
  });

  it("defers midnight-crossing 22:00-07:00 at 22:30 VN to 07:00 VN next day", () => {
    expect(nextQuietEnd(VN_2026_05_10_22_30, OVERNIGHT_QUIET)).toEqual(VN_2026_05_11_07_00);
    expect(nextQuietEnd(VN_2026_05_10_21_59, OVERNIGHT_QUIET)).toBeNull();
    expect(nextQuietEnd(VN_2026_05_11_07_00, OVERNIGHT_QUIET)).toBeNull();
  });

  it("handles midnight-crossing 23:00-01:00 both before and after midnight", () => {
    expect(nextQuietEnd(VN_2026_05_10_23_30, LATE_NIGHT_QUIET)).toEqual(VN_2026_05_11_01_00);
    expect(nextQuietEnd(VN_2026_05_11_00_30, LATE_NIGHT_QUIET)).toEqual(VN_2026_05_11_01_00);
    expect(nextQuietEnd(VN_2026_05_11_01_00, LATE_NIGHT_QUIET)).toBeNull();
  });

  it("handles same-day quiet window 12:00-14:00", () => {
    expect(nextQuietEnd(VN_2026_05_10_12_30, SAME_DAY_QUIET)).toEqual(VN_2026_05_10_14_00);
    expect(nextQuietEnd(VN_2026_05_10_11_59, SAME_DAY_QUIET)).toBeNull();
    expect(nextQuietEnd(VN_2026_05_10_14_00, SAME_DAY_QUIET)).toBeNull();
  });
});

describe("planDeliveries — quiet hours", () => {
  it("defers alert_fired at 22:30 VN to 07:00 VN next day without extra email delay", () => {
    const plan = planDeliveries(makeInput({ type: "alert_fired", now: VN_2026_05_10_22_30 }));

    expect(plan.emailLimitReached).toBe(false);
    expect(plan.deliveries).toEqual([
      { channel: "email", scheduledAt: VN_2026_05_11_07_00 },
      { channel: "telegram", scheduledAt: VN_2026_05_11_07_00 },
      { channel: "push", scheduledAt: VN_2026_05_11_07_00 },
    ]);
  });

  it("bypasses quiet hours for margin_warning at 22:30 VN with 60s email delay only", () => {
    const expectedEmailAt = new Date(VN_2026_05_10_22_30.getTime() + EMAIL_DELAY_MS);
    const plan = planDeliveries(makeInput({ type: "margin_warning", now: VN_2026_05_10_22_30 }));

    expect(plan.emailLimitReached).toBe(false);
    expect(plan.deliveries).toEqual([
      { channel: "email", scheduledAt: expectedEmailAt },
      { channel: "telegram", scheduledAt: VN_2026_05_10_22_30 },
      { channel: "push", scheduledAt: VN_2026_05_10_22_30 },
    ]);
  });

  it("defers 00:30 VN inside 23:00-01:00 and 12:30 VN inside 12:00-14:00", () => {
    const lateNight = planDeliveries(
      makeInput({
        type: "order_filled",
        now: VN_2026_05_11_00_30,
        settings: buildSettings({ quiet: LATE_NIGHT_QUIET }),
      }),
    );
    expect(lateNight.deliveries.map((d) => d.scheduledAt)).toEqual([
      VN_2026_05_11_01_00,
      VN_2026_05_11_01_00,
      VN_2026_05_11_01_00,
    ]);

    const sameDay = planDeliveries(
      makeInput({
        type: "alert_fired",
        now: VN_2026_05_10_12_30,
        settings: buildSettings({ quiet: SAME_DAY_QUIET }),
      }),
    );
    expect(sameDay.deliveries.map((d) => d.scheduledAt)).toEqual([
      VN_2026_05_10_14_00,
      VN_2026_05_10_14_00,
      VN_2026_05_10_14_00,
    ]);
  });
});

describe("planDeliveries — channel eligibility", () => {
  it("schedules email at now + 60s and telegram/push immediately when quiet hours are disabled", () => {
    const expectedEmailAt = new Date(VN_2026_05_10_22_30.getTime() + EMAIL_DELAY_MS);
    const plan = planDeliveries(
      makeInput({
        type: "alert_fired",
        now: VN_2026_05_10_22_30,
        settings: buildSettings({ quiet: DISABLED_QUIET }),
      }),
    );

    expect(plan.emailLimitReached).toBe(false);
    expect(plan.deliveries).toEqual([
      { channel: "email", scheduledAt: expectedEmailAt },
      { channel: "telegram", scheduledAt: VN_2026_05_10_22_30 },
      { channel: "push", scheduledAt: VN_2026_05_10_22_30 },
    ]);
  });

  it("omits email when unverified and omits disconnected channels or disabled preferences", () => {
    const unverified = planDeliveries(
      makeInput({
        type: "alert_fired",
        now: VN_2026_05_10_22_30,
        emailsSentToday: AT_CAP_EMAILS_SENT,
        settings: buildSettings({ quiet: DISABLED_QUIET, emailVerified: false }),
      }),
    );
    expect(unverified.emailLimitReached).toBe(false);
    expect(unverified.deliveries.map((d) => d.channel)).toEqual(["telegram", "push"]);

    const partial = planDeliveries(
      makeInput({
        type: "alert_fired",
        now: VN_2026_05_10_22_30,
        settings: buildSettings({
          quiet: DISABLED_QUIET,
          telegramConnected: false,
          disableChannel: { category: "alerts", channel: "push" },
        }),
      }),
    );
    expect(partial.deliveries.map((d) => d.channel)).toEqual(["email"]);
  });
});

describe("planDeliveries — email daily limit", () => {
  it("omits email and flags emailLimitReached at cap 20, allows email at 19", () => {
    const atCap = planDeliveries(
      makeInput({
        type: "alert_fired",
        now: VN_2026_05_10_22_30,
        emailsSentToday: AT_CAP_EMAILS_SENT,
        settings: buildSettings({ quiet: DISABLED_QUIET }),
      }),
    );
    expect(atCap.emailLimitReached).toBe(true);
    expect(atCap.deliveries.map((d) => d.channel)).toEqual(["telegram", "push"]);

    const belowCap = planDeliveries(
      makeInput({
        type: "alert_fired",
        now: VN_2026_05_10_22_30,
        emailsSentToday: BELOW_CAP_EMAILS_SENT,
        settings: buildSettings({ quiet: DISABLED_QUIET }),
      }),
    );
    expect(belowCap.emailLimitReached).toBe(false);
    expect(belowCap.deliveries.map((d) => d.channel)).toEqual(["email", "telegram", "push"]);
  });

  it("self-suppresses email for email_limit_reached without flagging emailLimitReached", () => {
    const plan = planDeliveries(
      makeInput({
        type: "email_limit_reached",
        now: VN_2026_05_10_22_30,
        emailsSentToday: AT_CAP_EMAILS_SENT,
        settings: buildSettings({ quiet: DISABLED_QUIET }),
      }),
    );

    expect(plan.emailLimitReached).toBe(false);
    expect(plan.deliveries.map((d) => d.channel)).toEqual(["telegram", "push"]);
  });
});

describe("in-app only notifications (BR-213)", () => {
  it.each(["blog_moderated", "blog_comment", "blog_reply"] as const)("plans no delivery and no email cap notice for %s", (type) => {
    const plan = planDeliveries({
      notification: { type, createdAt: VN_2026_05_10_11_59 },
      settings: buildSettings(),
      emailsSentToday: AT_CAP_EMAILS_SENT,
      now: VN_2026_05_10_11_59,
    });
    expect(plan).toEqual({ deliveries: [], emailLimitReached: false });
  });
});
