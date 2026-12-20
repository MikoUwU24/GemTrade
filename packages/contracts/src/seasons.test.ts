import { describe, expect, it } from "vitest";

import { problemCodeSchema } from "./market.js";
import {
  disqualifyRequestSchema,
  LEADERBOARD_KINDS,
  LEADERBOARD_RANGES,
  leaderboardQuerySchema,
  leaderboardResponseSchema,
  leaderboardRowSchema,
  SEASON_ACCOUNT_KINDS,
  SEASON_ENTRY_STATUSES,
  SEASON_MARKETS,
  SEASON_MIN_FILLS,
  SEASON_MIN_SYMBOLS,
  SEASON_STATUSES,
  seasonCurrency,
  seasonSchema,
  seasonStandingsResponseSchema,
  seasonStatus,
  seasonTimeZone,
  seasonWriteSchema,
  standingRowSchema,
  TOP_PUBLIC_RANKS,
  updateUserSettingsSchema,
  userSettingsSchema,
} from "./seasons.js";
import { accountSummarySchema } from "./trading.js";

const SAMPLE_SEASON_ID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_USER_ID = "22222222-2222-4222-8222-222222222222";
const SAMPLE_ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";
const START_DATE = "2030-06-01";
const MID_DATE = "2030-06-15";
const END_DATE = "2030-06-30";
const INITIAL_CASH = 1_000_000_000;
const MIN_FILLS_EXPECTED = 5;
const MIN_SYMBOLS_EXPECTED = 3;
const TOP_PUBLIC_RANKS_EXPECTED = 10;

describe("season constants", () => {
  it("exports canonical enum values and BR-95 thresholds", () => {
    expect(SEASON_MARKETS).toEqual(["vn", "us", "xetra", "lse", "paris", "tse"]);
    expect(SEASON_ACCOUNT_KINDS).toEqual(["base", "derivatives", "international"]);
    expect(LEADERBOARD_KINDS).toEqual(["base", "derivatives"]);
    expect(SEASON_STATUSES).toEqual(["upcoming", "running", "finished", "cancelled"]);
    expect(SEASON_ENTRY_STATUSES).toEqual(["active", "disqualified"]);
    expect(LEADERBOARD_RANGES).toEqual(["1m", "3m"]);
    expect(SEASON_MIN_FILLS).toBe(MIN_FILLS_EXPECTED);
    expect(SEASON_MIN_SYMBOLS).toBe(MIN_SYMBOLS_EXPECTED);
    expect(TOP_PUBLIC_RANKS).toBe(TOP_PUBLIC_RANKS_EXPECTED);
  });
});

describe("seasonStatus", () => {
  const baseSeason = {
    startsOn: START_DATE,
    endsOn: END_DATE,
    cancelledAt: null,
  };

  it("returns upcoming when todayVn is before startsOn", () => {
    expect(seasonStatus(baseSeason, "2030-05-31")).toBe("upcoming");
  });

  it("returns running on exact startsOn, inside window, and exact endsOn", () => {
    expect(seasonStatus(baseSeason, START_DATE)).toBe("running");
    expect(seasonStatus(baseSeason, MID_DATE)).toBe("running");
    expect(seasonStatus(baseSeason, END_DATE)).toBe("running");
  });

  it("returns finished when todayVn is after endsOn", () => {
    expect(seasonStatus(baseSeason, "2030-07-01")).toBe("finished");
  });

  it("returns cancelled regardless of date when cancelledAt is set", () => {
    const cancelled = { ...baseSeason, cancelledAt: "2030-05-15T00:00:00.000Z" };
    expect(seasonStatus(cancelled, "2030-05-01")).toBe("cancelled");
    expect(seasonStatus(cancelled, MID_DATE)).toBe("cancelled");
    expect(seasonStatus(cancelled, "2030-07-15")).toBe("cancelled");
  });
});

describe("season market facts (BR-199)", () => {
  it("reads the currency and time zone of the season market", () => {
    expect(seasonTimeZone("tse")).toBe("Asia/Tokyo");
    expect(seasonCurrency("lse")).toBe("GBP");
    expect(seasonTimeZone("vn")).toBe("Asia/Ho_Chi_Minh");
    expect(seasonCurrency("vn")).toBe("VND");
  });

  it("keeps international accounts out of the permanent leaderboard (BR-96)", () => {
    expect(leaderboardQuerySchema.safeParse({ kind: "international" }).success).toBe(false);
  });
});

describe("seasonWriteSchema", () => {
  const validPayload = {
    name: "  Mùa 1 - VN30  ",
    startsOn: START_DATE,
    endsOn: END_DATE,
    accountKind: "base" as const,
    initialCash: INITIAL_CASH,
  };

  it("defaults to the VN market so payloads written before BR-199 stay valid", () => {
    expect(seasonWriteSchema.parse(validPayload).market).toBe("vn");
  });

  it.each([
    ["us", "base", false],
    ["tse", "derivatives", false],
    ["vn", "international", false],
    ["tse", "international", true],
    ["lse", "international", true],
    ["vn", "derivatives", true],
  ] as const)("market %s with %s accounts is valid: %s (BR-199)", (market, accountKind, valid) => {
    expect(seasonWriteSchema.safeParse({ ...validPayload, market, accountKind }).success).toBe(valid);
  });

  it("accepts endsOn > startsOn, trims name, and defaults rules to {}", () => {
    const parsed = seasonWriteSchema.parse(validPayload);
    expect(parsed).toEqual({
      market: "vn",
      name: "Mùa 1 - VN30",
      startsOn: START_DATE,
      endsOn: END_DATE,
      accountKind: "base",
      initialCash: INITIAL_CASH,
      rules: {},
    });
  });

  it("rejects endsOn === startsOn and endsOn < startsOn", () => {
    expect(
      seasonWriteSchema.safeParse({ ...validPayload, endsOn: validPayload.startsOn }).success,
    ).toBe(false);
    expect(
      seasonWriteSchema.safeParse({ ...validPayload, endsOn: "2030-05-31" }).success,
    ).toBe(false);
  });

  it("rejects blank name or non-positive initialCash", () => {
    expect(seasonWriteSchema.safeParse({ ...validPayload, name: "   " }).success).toBe(false);
    expect(seasonWriteSchema.safeParse({ ...validPayload, initialCash: 0 }).success).toBe(false);
  });
});

describe("standingRowSchema", () => {
  const validRow = {
    rank: 1,
    nickname: "trader_vn",
    twr: 0.145,
    maxDrawdown: 0.04,
    fillCount: 12,
    eligible: true,
  };

  it("accepts valid eligible and ineligible standing rows", () => {
    expect(standingRowSchema.parse(validRow)).toEqual(validRow);
    const ineligible = { ...validRow, rank: null, eligible: false, fillCount: 2 };
    expect(standingRowSchema.parse(ineligible)).toEqual(ineligible);
  });

  it("rejects unknown fields to prevent PII or position leakage", () => {
    expect(standingRowSchema.safeParse({ ...validRow, userId: SAMPLE_USER_ID }).success).toBe(
      false,
    );
    expect(
      standingRowSchema.safeParse({ ...validRow, email: "trader@example.com" }).success,
    ).toBe(false);
    expect(standingRowSchema.safeParse({ ...validRow, positions: [] }).success).toBe(false);
  });

  it("validates seasonStandingsResponseSchema", () => {
    const response = {
      seasonId: SAMPLE_SEASON_ID,
      asOf: MID_DATE,
      standings: [validRow],
      me: validRow,
    };
    expect(seasonStandingsResponseSchema.parse(response)).toEqual(response);
  });
});

describe("leaderboard schemas", () => {
  it("validates range and kind in leaderboardQuerySchema", () => {
    expect(leaderboardQuerySchema.parse({})).toEqual({ range: "1m", kind: "base" });
    expect(leaderboardQuerySchema.parse({ range: "3m", kind: "derivatives" })).toEqual({
      range: "3m",
      kind: "derivatives",
    });
    expect(leaderboardQuerySchema.safeParse({ range: "1y", kind: "base" }).success).toBe(false);
    expect(leaderboardQuerySchema.safeParse({ range: "1m", kind: "combined" }).success).toBe(false);
  });

  it("validates leaderboardRowSchema strictly and leaderboardResponseSchema", () => {
    const row = { rank: 1, nickname: "alpha", twr: 0.21, maxDrawdown: 0.05 };
    expect(leaderboardRowSchema.parse(row)).toEqual(row);
    expect(leaderboardRowSchema.safeParse({ ...row, userId: SAMPLE_USER_ID }).success).toBe(false);
    expect(
      leaderboardResponseSchema.parse({
        range: "1m",
        kind: "base",
        asOf: MID_DATE,
        rows: [row],
      }),
    ).toEqual({
      range: "1m",
      kind: "base",
      asOf: MID_DATE,
      rows: [row],
    });
  });
});

describe("season, settings, and competition account schemas", () => {
  it("validates seasonSchema, disqualifyRequestSchema, and userSettingsSchema", () => {
    const season = {
      id: SAMPLE_SEASON_ID,
      name: "Mùa 1",
      market: "vn" as const,
      startsOn: START_DATE,
      endsOn: END_DATE,
      accountKind: "base" as const,
      initialCash: INITIAL_CASH,
      rules: {},
      status: "upcoming" as const,
      createdAt: "2030-05-01T00:00:00.000Z",
      cancelledAt: null,
    };
    expect(seasonSchema.parse(season)).toEqual(season);

    expect(
      disqualifyRequestSchema.parse({ userId: SAMPLE_USER_ID, reason: "  Vi phạm quy chế  " }),
    ).toEqual({ userId: SAMPLE_USER_ID, reason: "Vi phạm quy chế" });
    expect(
      disqualifyRequestSchema.safeParse({ userId: SAMPLE_USER_ID, reason: "   " }).success,
    ).toBe(false);

    expect(userSettingsSchema.parse({ publicPerformance: false, startPage: "dashboard" })).toEqual({
      publicPerformance: false,
      startPage: "dashboard",
      boardColumns: null,
      onboardingDone: false,
    });
    expect(updateUserSettingsSchema.parse({ publicPerformance: true })).toEqual({
      publicPerformance: true,
    });
    expect(updateUserSettingsSchema.parse({ publicPerformance: true, startPage: "home" }).startPage).toBe("home");
    expect(updateUserSettingsSchema.safeParse({ publicPerformance: true, startPage: "board" }).success).toBe(false);
  });
});

describe("problem codes and competition account summary", () => {
  it("includes season and permission problem codes and competition account fields", () => {
    for (const code of [
      "FORBIDDEN",
      "ACCOUNT_NOT_RESETTABLE",
      "SEASON_ALREADY_JOINED",
      "SEASON_REGISTRATION_CLOSED",
      "SEASON_NOT_RUNNING",
      "SEASON_LOCKED",
    ]) {
      expect(problemCodeSchema.parse(code)).toBe(code);
    }

    const summary = {
      id: SAMPLE_ACCOUNT_ID,
      kind: "base" as const,
      purpose: "competition" as const,
      seasonId: SAMPLE_SEASON_ID,
      status: "active" as const,
      periodNo: 1,
      initialCash: INITIAL_CASH,
      createdAt: "2030-06-01T00:00:00.000Z",
      closedAt: null,
      resetAvailableAt: null,
    };
    expect(accountSummarySchema.parse(summary)).toEqual(summary);
  });
});
