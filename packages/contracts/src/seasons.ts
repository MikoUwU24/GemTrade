import { z } from "zod";

import { boardColumnsSchema } from "./board-columns.js";
import { type Currency, type Market, MARKET_CURRENCY, MARKET_TIME_ZONE, MARKETS } from "./markets.js";

/** BR-199: a season belongs to exactly one market. */
export const SEASON_MARKETS = MARKETS;
/** `international` is the only kind of a non-VN season and is never used by a VN one. */
export const SEASON_ACCOUNT_KINDS = ["base", "derivatives", "international"] as const;
/** BR-96: the permanent leaderboard covers VN personal accounts only. */
export const LEADERBOARD_KINDS = ["base", "derivatives"] as const;
export const SEASON_STATUSES = ["upcoming", "running", "finished", "cancelled"] as const;
export const SEASON_ENTRY_STATUSES = ["active", "disqualified"] as const;
export const SEASON_MIN_FILLS = 5;
export const SEASON_MIN_SYMBOLS = 3;
export const TOP_PUBLIC_RANKS = 10;
export const LEADERBOARD_RANGES = ["1m", "3m"] as const;

const SEASON_NAME_MIN_LENGTH = 1;
const SEASON_NAME_MAX_LENGTH = 80;
const DISQUALIFY_REASON_MIN_LENGTH = 1;
const DISQUALIFY_REASON_MAX_LENGTH = 300;

export const seasonMarketSchema = z.enum(SEASON_MARKETS);
export const seasonAccountKindSchema = z.enum(SEASON_ACCOUNT_KINDS);
const leaderboardKindSchema = z.enum(LEADERBOARD_KINDS);
export const seasonStatusSchema = z.enum(SEASON_STATUSES);
export const seasonEntryStatusSchema = z.enum(SEASON_ENTRY_STATUSES);
export const leaderboardRangeSchema = z.enum(LEADERBOARD_RANGES);

export function seasonTimeZone(market: Market): string {
  return MARKET_TIME_ZONE[market];
}

export function seasonCurrency(market: Market): Currency {
  return MARKET_CURRENCY[market];
}

export const seasonWriteSchema = z
  .object({
    market: seasonMarketSchema.default("vn"),
    name: z.string().trim().min(SEASON_NAME_MIN_LENGTH).max(SEASON_NAME_MAX_LENGTH),
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    accountKind: seasonAccountKindSchema,
    initialCash: z.int().positive(),
    rules: z.record(z.string(), z.unknown()).default({}),
  })
  .refine((value) => value.endsOn > value.startsOn, {
    message: "endsOn must be after startsOn",
    path: ["endsOn"],
  })
  .refine((value) => (value.market === "vn") === (value.accountKind !== "international"), {
    message: "a VN season takes base or derivatives accounts, every other market takes international accounts",
    path: ["accountKind"],
  });

export const seasonSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  market: seasonMarketSchema,
  startsOn: z.iso.date(),
  endsOn: z.iso.date(),
  accountKind: seasonAccountKindSchema,
  initialCash: z.int().positive(),
  rules: z.record(z.string(), z.unknown()),
  status: seasonStatusSchema,
  createdAt: z.iso.datetime(),
  cancelledAt: z.iso.datetime().nullable(),
});

export const seasonListSchema = z.object({
  seasons: z.array(seasonSchema),
});

/** `today` is the calendar date in the season market's time zone (`seasonTimeZone`). */
export function seasonStatus(
  season: {
    readonly startsOn: string;
    readonly endsOn: string;
    readonly cancelledAt: string | null;
  },
  today: string,
): SeasonStatus {
  if (season.cancelledAt !== null) {
    return "cancelled";
  }
  if (today < season.startsOn) {
    return "upcoming";
  }
  if (today > season.endsOn) {
    return "finished";
  }
  return "running";
}

/** BR-05: nickname shown for a finished-season standing whose user has been purged. */
export const DELETED_USER_NICKNAME = "Người dùng đã xóa";

export const standingRowSchema = z.strictObject({
  rank: z.int().positive().nullable(),
  nickname: z.string(),
  twr: z.number().finite(),
  maxDrawdown: z.number().finite(),
  fillCount: z.int().nonnegative(),
  eligible: z.boolean(),
});

export const seasonStandingsResponseSchema = z.object({
  seasonId: z.uuid(),
  asOf: z.iso.date().nullable(),
  standings: z.array(standingRowSchema),
  me: standingRowSchema.nullable(),
});

export const meSeasonEntrySchema = z.object({
  seasonId: z.uuid(),
  accountId: z.uuid(),
  status: seasonEntryStatusSchema,
  disqualifiedReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const meSeasonSummarySchema = meSeasonEntrySchema.extend({
  name: z.string(),
  market: seasonMarketSchema,
  startsOn: z.iso.date(),
  endsOn: z.iso.date(),
  accountKind: seasonAccountKindSchema,
  seasonStatus: seasonStatusSchema,
});

export const meSeasonsResponseSchema = z.object({
  entries: z.array(meSeasonSummarySchema),
});

export const adminSeasonEntrySchema = z.object({
  seasonId: z.uuid(),
  userId: z.uuid(),
  email: z.string(),
  nickname: z.string(),
  accountId: z.uuid(),
  status: seasonEntryStatusSchema,
  disqualifiedReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const adminSeasonEntriesResponseSchema = z.object({
  entries: z.array(adminSeasonEntrySchema),
});

export const disqualifyRequestSchema = z.object({
  userId: z.uuid(),
  reason: z.string().trim().min(DISQUALIFY_REASON_MIN_LENGTH).max(DISQUALIFY_REASON_MAX_LENGTH),
});

export const leaderboardQuerySchema = z.object({
  range: leaderboardRangeSchema.default("1m"),
  kind: leaderboardKindSchema.default("base"),
});

export const leaderboardRowSchema = z.strictObject({
  rank: z.int().positive(),
  nickname: z.string(),
  twr: z.number().finite(),
  maxDrawdown: z.number().finite(),
});

export const leaderboardResponseSchema = z.object({
  range: leaderboardRangeSchema,
  kind: leaderboardKindSchema,
  asOf: z.iso.date().nullable(),
  rows: z.array(leaderboardRowSchema),
});

/** BR-118: where a signed-in user lands on `/`. */
export const START_PAGES = ["dashboard", "home"] as const;
export const startPageSchema = z.enum(START_PAGES);

export const userSettingsSchema = z.object({
  publicPerformance: z.boolean(),
  startPage: startPageSchema,
  boardColumns: boardColumnsSchema.nullable().default(null),
  onboardingDone: z.boolean().default(false),
});

export const updateUserSettingsSchema = z.object({
  /** Optional since S14 (a tour or board-layout save sends only its own field); omitted keeps the stored value. */
  publicPerformance: z.boolean().optional(),
  /** Optional so clients written before S12 keep working; omitted keeps the stored value. */
  startPage: startPageSchema.optional(),
  boardColumns: boardColumnsSchema.nullable().optional(),
  onboardingDone: z.boolean().optional(),
});

export type StartPage = z.infer<typeof startPageSchema>;
export type SeasonMarket = z.infer<typeof seasonMarketSchema>;
export type SeasonAccountKind = z.infer<typeof seasonAccountKindSchema>;
export type LeaderboardKind = z.infer<typeof leaderboardKindSchema>;
export type SeasonStatus = z.infer<typeof seasonStatusSchema>;
export type SeasonEntryStatus = z.infer<typeof seasonEntryStatusSchema>;
export type LeaderboardRange = z.infer<typeof leaderboardRangeSchema>;
export type SeasonWrite = z.infer<typeof seasonWriteSchema>;
export type Season = z.infer<typeof seasonSchema>;
export type SeasonList = z.infer<typeof seasonListSchema>;
export type StandingRow = z.infer<typeof standingRowSchema>;
export type SeasonStandingsResponse = z.infer<typeof seasonStandingsResponseSchema>;
export type MeSeasonEntry = z.infer<typeof meSeasonEntrySchema>;
export type MeSeasonSummary = z.infer<typeof meSeasonSummarySchema>;
export type MeSeasonsResponse = z.infer<typeof meSeasonsResponseSchema>;
export type AdminSeasonEntry = z.infer<typeof adminSeasonEntrySchema>;
export type AdminSeasonEntriesResponse = z.infer<typeof adminSeasonEntriesResponseSchema>;
export type DisqualifyRequest = z.infer<typeof disqualifyRequestSchema>;
export type LeaderboardQuery = z.infer<typeof leaderboardQuerySchema>;
export type LeaderboardRow = z.infer<typeof leaderboardRowSchema>;
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;
export type UserSettings = z.infer<typeof userSettingsSchema>;
export type UpdateUserSettings = z.infer<typeof updateUserSettingsSchema>;
