import {
  LEADERBOARD_RANGES,
  SEASON_ACCOUNT_KINDS,
  type LeaderboardRange,
  type LeaderboardResponse,
  type LeaderboardRow,
  type SeasonAccountKind,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

const LEADERBOARD_CACHE_TTL_SECONDS = 300;
export const LEADERBOARD_GENERATION_KEY = "lb:gen";
const TWO_KEYS = 2;

const SET_IF_GEN_MATCHES_LUA = `
local gen = redis.call("GET", KEYS[2])
if not gen then gen = "0" end
if gen == ARGV[3] then
  redis.call("SET", KEYS[1], ARGV[1], "EX", tonumber(ARGV[2]))
  return 1
end
return 0
`;

const LEADERBOARD_MAX_ROWS = 100;
const LOOKBACK_DAYS: Readonly<Record<LeaderboardRange, number>> = {
  "1m": 30,
  "3m": 90,
};
const DATE_PAD = 2;
const YEAR_PAD = 4;
const NAV_ACCOUNT_ID = "portfolio_nav_daily.account_id" as const;
const NAV_DATE = "portfolio_nav_daily.date" as const;

export function leaderboardCacheKey(kind: SeasonAccountKind, range: LeaderboardRange): string {
  return `lb:${kind}:${range}`;
}

const ALL_LEADERBOARD_CACHE_KEYS: readonly string[] = SEASON_ACCOUNT_KINDS.flatMap((kind) =>
  LEADERBOARD_RANGES.map((range) => leaderboardCacheKey(kind, range)),
);

/** Atomically advances the leaderboard generation counter and drops cached snapshots so in-flight reads cannot re-poison cache. */
export async function bumpLeaderboardGeneration(redis: Redis): Promise<number> {
  const nextGen = await redis.incr(LEADERBOARD_GENERATION_KEY);
  await redis.del(...ALL_LEADERBOARD_CACHE_KEYS);
  return nextGen;
}

/** Writes a computed leaderboard snapshot only if `lb:gen` has not changed since the read started. */
export async function writeLeaderboardCacheIfCurrent(
  redis: Redis,
  input: { readonly cacheKey: string; readonly payload: string; readonly expectedGeneration: string },
): Promise<boolean> {
  const written = await redis.eval(
    SET_IF_GEN_MATCHES_LUA,
    TWO_KEYS,
    input.cacheKey,
    LEADERBOARD_GENERATION_KEY,
    input.payload,
    LEADERBOARD_CACHE_TTL_SECONDS,
    input.expectedGeneration,
  );
  return Number(written) === 1;
}

export interface ComputeLeaderboardInput {
  readonly range: LeaderboardRange;
  readonly kind: SeasonAccountKind;
  readonly now: Date;
}

interface AnchorRow {
  readonly account_id: string;
  readonly user_id: string;
  readonly nickname: string;
  readonly twr_index: string;
}

interface RankedCandidate {
  readonly userId: string;
  readonly nickname: string;
  readonly twr: number;
  readonly maxDrawdown: number;
}

function subtractCalendarDays(isoDate: string, days: number): string {
  const [yearPart, monthPart, dayPart] = isoDate.split("-");
  const shifted = new Date(
    Date.UTC(Number(yearPart), Number(monthPart) - 1, Number(dayPart) - days),
  );
  const year = String(shifted.getUTCFullYear()).padStart(YEAR_PAD, "0");
  const month = String(shifted.getUTCMonth() + 1).padStart(DATE_PAD, "0");
  const day = String(shifted.getUTCDate()).padStart(DATE_PAD, "0");
  return `${year}-${month}-${day}`;
}

function computeMaxDrawdown(startTwrIndex: number, series: readonly number[]): number {
  let peak = startTwrIndex;
  let maxDrawdown = 0;
  for (const value of series) {
    if (!Number.isFinite(value)) continue;
    if (value > peak) {
      peak = value;
    }
    if (peak > 0) {
      const drawdown = Math.min(1, Math.max(0, (peak - value) / peak));
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
  }
  return maxDrawdown;
}

function eligibleNavQuery(db: Kysely<DB>, kind: SeasonAccountKind) {
  return db
    .selectFrom("portfolio_nav_daily")
    .innerJoin("paper_accounts", "paper_accounts.id", NAV_ACCOUNT_ID)
    .innerJoin("users", "users.id", "paper_accounts.user_id")
    .innerJoin("user_settings", "user_settings.user_id", "users.id")
    .where("paper_accounts.purpose", "=", "personal")
    .where("paper_accounts.status", "=", "active")
    .where("paper_accounts.kind", "=", kind)
    .where("user_settings.public_performance", "=", true)
    .where("users.deleted_at", "is", null);
}

async function loadLatestNavDate(
  db: Kysely<DB>,
  input: { readonly kind: SeasonAccountKind; readonly todayVn: string },
): Promise<string | null> {
  const row = await eligibleNavQuery(db, input.kind)
    .select((eb) => eb.fn.max(NAV_DATE).as("latest_date"))
    .where(NAV_DATE, "<=", input.todayVn)
    .executeTakeFirst();
  return row?.latest_date ?? null;
}

async function loadAnchorRows(
  db: Kysely<DB>,
  input: { readonly kind: SeasonAccountKind; readonly startDate: string },
): Promise<AnchorRow[]> {
  return eligibleNavQuery(db, input.kind)
    .distinctOn(NAV_ACCOUNT_ID)
    .select([
      NAV_ACCOUNT_ID,
      "users.id as user_id",
      "users.nickname",
      "portfolio_nav_daily.twr_index",
    ])
    .where(NAV_DATE, "<=", input.startDate)
    .orderBy(NAV_ACCOUNT_ID, "asc")
    .orderBy(NAV_DATE, "desc")
    .execute();
}

async function loadWindowSeriesByAccount(
  db: Kysely<DB>,
  input: {
    readonly kind: SeasonAccountKind;
    readonly startDate: string;
    readonly endDate: string;
  },
): Promise<Map<string, number[]>> {
  const rows = await eligibleNavQuery(db, input.kind)
    .select([NAV_ACCOUNT_ID, "portfolio_nav_daily.twr_index"])
    .where(NAV_DATE, ">", input.startDate)
    .where(NAV_DATE, "<=", input.endDate)
    .orderBy(NAV_ACCOUNT_ID, "asc")
    .orderBy(NAV_DATE, "asc")
    .execute();

  const byAccount = new Map<string, number[]>();
  for (const row of rows) {
    const existing = byAccount.get(row.account_id);
    const value = Number(row.twr_index);
    if (existing === undefined) {
      byAccount.set(row.account_id, [value]);
    } else {
      existing.push(value);
    }
  }
  return byAccount;
}

function compareCandidates(left: RankedCandidate, right: RankedCandidate): number {
  if (right.twr !== left.twr) return right.twr - left.twr;
  if (left.maxDrawdown !== right.maxDrawdown) return left.maxDrawdown - right.maxDrawdown;
  if (left.userId < right.userId) return -1;
  if (left.userId > right.userId) return 1;
  return 0;
}

function rankCandidates(
  anchors: readonly AnchorRow[],
  windowByAccount: ReadonlyMap<string, readonly number[]>,
): LeaderboardRow[] {
  const candidates: RankedCandidate[] = [];
  for (const anchor of anchors) {
    const startTwrIndex = Number(anchor.twr_index);
    if (!Number.isFinite(startTwrIndex) || startTwrIndex <= 0) continue;

    const series = windowByAccount.get(anchor.account_id);
    if (series === undefined || series.length === 0) continue;

    const endTwrIndex = series[series.length - 1];
    if (endTwrIndex === undefined || !Number.isFinite(endTwrIndex)) continue;

    candidates.push({
      userId: anchor.user_id,
      nickname: anchor.nickname,
      twr: endTwrIndex / startTwrIndex - 1,
      maxDrawdown: computeMaxDrawdown(startTwrIndex, series),
    });
  }

  candidates.sort(compareCandidates);
  return candidates.slice(0, LEADERBOARD_MAX_ROWS).map((candidate, index) => ({
    rank: index + 1,
    nickname: candidate.nickname,
    twr: candidate.twr,
    maxDrawdown: candidate.maxDrawdown,
  }));
}

export async function computeLeaderboard(
  db: Kysely<DB>,
  input: ComputeLeaderboardInput,
): Promise<LeaderboardResponse> {
  const todayVn = tradingDateOf(input.now);
  const latestDate = await loadLatestNavDate(db, { kind: input.kind, todayVn });
  if (latestDate === null) {
    return { range: input.range, kind: input.kind, asOf: null, rows: [] };
  }

  const startDate = subtractCalendarDays(latestDate, LOOKBACK_DAYS[input.range]);
  const [anchors, windowByAccount] = await Promise.all([
    loadAnchorRows(db, { kind: input.kind, startDate }),
    loadWindowSeriesByAccount(db, { kind: input.kind, startDate, endDate: latestDate }),
  ]);

  const rows = rankCandidates(anchors, windowByAccount);
  return { range: input.range, kind: input.kind, asOf: latestDate, rows };
}
