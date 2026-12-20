import {
  CATEGORY_OF,
  IN_APP_ONLY_TYPES,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationSettings,
  type NotificationType,
} from "@gemtrade/contracts";

export interface QuietHours {
  readonly enabled: boolean;
  readonly start: string;
  readonly end: string;
}

export interface PlanInput {
  readonly notification: { readonly type: NotificationType; readonly createdAt: Date };
  readonly settings: NotificationSettings;
  readonly emailsSentToday: number;
  readonly now: Date;
}

export interface PlannedDelivery {
  readonly channel: NotificationChannel;
  readonly scheduledAt: Date;
}

export interface Plan {
  readonly deliveries: readonly PlannedDelivery[];
  readonly emailLimitReached: boolean;
}

interface ClockTime {
  readonly hour: number;
  readonly minute: number;
  readonly totalMinutes: number;
}

const VN_UTC_OFFSET_HOURS = 7;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1_000;
const VN_UTC_OFFSET_MS = VN_UTC_OFFSET_HOURS * MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND;
const EMAIL_DELAY_MS = SECONDS_PER_MINUTE * MS_PER_SECOND;
export const EMAIL_DAILY_CAP = 20;
const SAME_DAY_OFFSET = 0;
const NEXT_DAY_OFFSET = 1;
const TIME_RADIX = 10;
const QUIET_BYPASS_CATEGORY: NotificationCategory = "margin";
const EMAIL_SELF_SUPPRESSED_TYPE: NotificationType = "email_limit_reached";

function parseClockTime(value: string): ClockTime {
  const [rawHour = "0", rawMinute = "0"] = value.split(":");
  const hour = Number.parseInt(rawHour, TIME_RADIX);
  const minute = Number.parseInt(rawMinute, TIME_RADIX);
  return { hour, minute, totalMinutes: hour * MINUTES_PER_HOUR + minute };
}

function buildVnDateTime(vnDate: Date, dayOffset: number, time: ClockTime): Date {
  const utcMs =
    Date.UTC(
      vnDate.getUTCFullYear(),
      vnDate.getUTCMonth(),
      vnDate.getUTCDate() + dayOffset,
      time.hour,
      time.minute,
    ) - VN_UTC_OFFSET_MS;
  return new Date(utcMs);
}

function scheduleTimeFor(channel: NotificationChannel, now: Date, quietEnd: Date | null): Date {
  if (quietEnd !== null) {
    return new Date(quietEnd.getTime());
  }
  if (channel === "email") {
    return new Date(now.getTime() + EMAIL_DELAY_MS);
  }
  return new Date(now.getTime());
}

function isEmailEligible(input: PlanInput, category: NotificationCategory): boolean {
  return (
    input.notification.type !== EMAIL_SELF_SUPPRESSED_TYPE &&
    input.settings.channels.email.verified &&
    input.settings.preferences[category].email
  );
}

/** Returns the upcoming quiet-hours end timestamp in UTC (evaluated in VN UTC+7), or null when outside quiet hours. */
export function nextQuietEnd(now: Date, quiet: QuietHours): Date | null {
  if (!quiet.enabled) {
    return null;
  }

  const start = parseClockTime(quiet.start);
  const end = parseClockTime(quiet.end);
  if (start.totalMinutes === end.totalMinutes) {
    return null;
  }

  const vnDate = new Date(now.getTime() + VN_UTC_OFFSET_MS);
  const vnMinute = vnDate.getUTCHours() * MINUTES_PER_HOUR + vnDate.getUTCMinutes();

  if (start.totalMinutes > end.totalMinutes) {
    if (vnMinute >= start.totalMinutes) {
      return buildVnDateTime(vnDate, NEXT_DAY_OFFSET, end);
    }
    if (vnMinute < end.totalMinutes) {
      return buildVnDateTime(vnDate, SAME_DAY_OFFSET, end);
    }
    return null;
  }

  if (vnMinute >= start.totalMinutes && vnMinute < end.totalMinutes) {
    return buildVnDateTime(vnDate, SAME_DAY_OFFSET, end);
  }
  return null;
}

/** Plans external channel deliveries for a notification applying eligibility, quiet hours (BR-71), and email cap (BR-73). */
export function planDeliveries(input: PlanInput): Plan {
  if (IN_APP_ONLY_TYPES.has(input.notification.type)) return { deliveries: [], emailLimitReached: false };
  const category = CATEGORY_OF[input.notification.type];
  const quietEnd =
    category === QUIET_BYPASS_CATEGORY ? null : nextQuietEnd(input.now, input.settings.quiet);

  const deliveries: PlannedDelivery[] = [];
  const emailEligible = isEmailEligible(input, category);
  const emailLimitReached = emailEligible && input.emailsSentToday >= EMAIL_DAILY_CAP;

  if (emailEligible && !emailLimitReached) {
    deliveries.push({
      channel: "email",
      scheduledAt: scheduleTimeFor("email", input.now, quietEnd),
    });
  }

  if (input.settings.channels.telegram.connected && input.settings.preferences[category].telegram) {
    deliveries.push({
      channel: "telegram",
      scheduledAt: scheduleTimeFor("telegram", input.now, quietEnd),
    });
  }

  if (input.settings.channels.push.connected && input.settings.preferences[category].push) {
    deliveries.push({
      channel: "push",
      scheduledAt: scheduleTimeFor("push", input.now, quietEnd),
    });
  }

  return { deliveries, emailLimitReached };
}
