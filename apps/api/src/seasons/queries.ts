import {
  type AdminSeasonEntry,
  type MeSeasonEntry,
  type MeSeasonSummary,
  type Season,
  type SeasonAccountKind,
  type SeasonEntryStatus,
  type SeasonMarket,
  seasonStatus,
  seasonTimeZone,
  type SeasonWrite,
} from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import { closeOrder, createCompetitionAccount, lockAccount } from "@gemtrade/trading-store";
import { type Kysely, sql, type Transaction } from "kysely";

const UNIQUE_VIOLATION_SQLSTATE = "23505";

const SEASON_COLUMNS = [
  "id",
  "name",
  "market",
  "starts_on",
  "ends_on",
  "account_kind",
  "initial_cash",
  "rules",
  "created_at",
  "cancelled_at",
] as const;

interface SeasonRow {
  readonly id: string;
  readonly name: string;
  readonly market: string;
  readonly starts_on: string;
  readonly ends_on: string;
  readonly account_kind: string;
  readonly initial_cash: number;
  readonly rules: unknown;
  readonly created_at: Date;
  readonly cancelled_at: Date | null;
}

export class SeasonNotFoundError extends Error {
  constructor(seasonId: string) {
    super(`Season ${seasonId} not found.`);
    this.name = "SeasonNotFoundError";
  }
}

export class SeasonRegistrationClosedError extends Error {
  constructor(seasonId: string, status: string) {
    super(`Season ${seasonId} registration is closed (status: ${status}).`);
    this.name = "SeasonRegistrationClosedError";
  }
}

export class SeasonAlreadyJoinedError extends Error {
  constructor(seasonId: string) {
    super(`User has already joined season ${seasonId}.`);
    this.name = "SeasonAlreadyJoinedError";
  }
}

export class SeasonLockedError extends Error {
  constructor(seasonId: string, reason: string) {
    super(`Season ${seasonId} is locked: ${reason}.`);
    this.name = "SeasonLockedError";
  }
}

export class SeasonStartDateInvalidError extends Error {
  constructor(input: { readonly startsOn: string; readonly today: string; readonly market: SeasonMarket }) {
    super(
      `Season startsOn (${input.startsOn}) must be after today (${input.today}, ${seasonTimeZone(input.market)}) so participants can register.`,
    );
    this.name = "SeasonStartDateInvalidError";
  }
}

export class SeasonEntryNotFoundError extends Error {
  constructor(seasonId: string, userId: string) {
    super(`Entry for user ${userId} in season ${seasonId} not found.`);
    this.name = "SeasonEntryNotFoundError";
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION_SQLSTATE
  );
}

function toRulesRecord(rules: unknown): Record<string, unknown> {
  return typeof rules === "object" && rules !== null && !Array.isArray(rules)
    ? (rules as Record<string, unknown>)
    : {};
}

/** Today's date where the season's market trades (BR-199). */
export function seasonToday(market: string, now: Date): string {
  return tradingDateOf(now, seasonTimeZone(market as SeasonMarket));
}

function assertStartsAfterToday(write: SeasonWrite, now: Date): void {
  const today = seasonToday(write.market, now);
  if (write.startsOn <= today) {
    throw new SeasonStartDateInvalidError({ startsOn: write.startsOn, today, market: write.market });
  }
}

function toSeasonDto(row: SeasonRow, now: Date): Season {
  const cancelledAt = row.cancelled_at === null ? null : row.cancelled_at.toISOString();
  return {
    id: row.id,
    name: row.name,
    market: row.market as SeasonMarket,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    accountKind: row.account_kind as SeasonAccountKind,
    initialCash: row.initial_cash,
    rules: toRulesRecord(row.rules),
    status: seasonStatus(
      { startsOn: row.starts_on, endsOn: row.ends_on, cancelledAt },
      seasonToday(row.market, now),
    ),
    createdAt: row.created_at.toISOString(),
    cancelledAt,
  };
}

export async function listSeasons(
  db: Kysely<DB>,
  input: { readonly now: Date; readonly market?: SeasonMarket },
): Promise<Season[]> {
  const { now, market } = input;
  const rows = await db
    .selectFrom("seasons")
    .select(SEASON_COLUMNS)
    .$if(market !== undefined, (query) => query.where("market", "=", market as SeasonMarket))
    .orderBy("starts_on", "desc")
    .orderBy("created_at", "desc")
    .execute();
  return rows.map((row) => toSeasonDto(row, now));
}

export async function findSeasonById(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly now: Date },
): Promise<Season | undefined> {
  const row = await db
    .selectFrom("seasons")
    .select(SEASON_COLUMNS)
    .where("id", "=", input.seasonId)
    .executeTakeFirst();
  return row === undefined ? undefined : toSeasonDto(row, input.now);
}

export async function listMySeasons(
  db: Kysely<DB>,
  input: { readonly userId: string; readonly now: Date },
): Promise<MeSeasonSummary[]> {
  const rows = await db
    .selectFrom("season_entries")
    .innerJoin("seasons", "seasons.id", "season_entries.season_id")
    .select([
      "season_entries.season_id as seasonId",
      "season_entries.account_id as accountId",
      "season_entries.status as status",
      "season_entries.disqualified_reason as disqualifiedReason",
      "season_entries.created_at as createdAt",
      "seasons.name as name",
      "seasons.market as market",
      "seasons.starts_on as startsOn",
      "seasons.ends_on as endsOn",
      "seasons.account_kind as accountKind",
      "seasons.cancelled_at as cancelledAt",
    ])
    .where("season_entries.user_id", "=", input.userId)
    .orderBy("season_entries.created_at", "desc")
    .execute();

  return rows.map((row) => ({
    seasonId: row.seasonId,
    accountId: row.accountId,
    status: row.status as SeasonEntryStatus,
    disqualifiedReason: row.disqualifiedReason,
    createdAt: row.createdAt.toISOString(),
    name: row.name,
    market: row.market as SeasonMarket,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    accountKind: row.accountKind as SeasonAccountKind,
    seasonStatus: seasonStatus(
      {
        startsOn: row.startsOn,
        endsOn: row.endsOn,
        cancelledAt: row.cancelledAt === null ? null : row.cancelledAt.toISOString(),
      },
      seasonToday(row.market, input.now),
    ),
  }));
}

async function loadJoinableSeason(
  trx: Parameters<Parameters<ReturnType<Kysely<DB>["transaction"]>["execute"]>[0]>[0],
  input: { readonly seasonId: string; readonly userId: string; readonly now: Date },
): Promise<SeasonRow> {
  const lockKey = `season_join:${input.seasonId}:${input.userId}`;
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`.execute(trx);

  const season = await trx
    .selectFrom("seasons")
    .select(SEASON_COLUMNS)
    .where("id", "=", input.seasonId)
    .forShare()
    .executeTakeFirst();
  if (season === undefined) {
    throw new SeasonNotFoundError(input.seasonId);
  }
  const status = toSeasonDto(season, input.now).status;
  if (status !== "upcoming") {
    throw new SeasonRegistrationClosedError(input.seasonId, status);
  }
  const existing = await trx
    .selectFrom("season_entries")
    .select("account_id")
    .where("season_id", "=", input.seasonId)
    .where("user_id", "=", input.userId)
    .executeTakeFirst();
  if (existing !== undefined) {
    throw new SeasonAlreadyJoinedError(input.seasonId);
  }
  return season;
}

async function executeJoinSeasonTx(
  trx: Parameters<Parameters<ReturnType<Kysely<DB>["transaction"]>["execute"]>[0]>[0],
  input: { readonly seasonId: string; readonly userId: string; readonly now: Date },
): Promise<MeSeasonEntry> {
  const season = await loadJoinableSeason(trx, input);
  const account = await createCompetitionAccount(trx, {
    userId: input.userId,
    seasonId: input.seasonId,
    kind: season.account_kind as SeasonAccountKind,
    market: season.market as SeasonMarket,
    initialCash: season.initial_cash,
    now: input.now,
  });

  const entry = await trx
    .insertInto("season_entries")
    .values({
      season_id: input.seasonId,
      user_id: input.userId,
      account_id: account.id,
      status: "active",
      created_at: input.now,
    })
    .returning(["season_id", "account_id", "status", "disqualified_reason", "created_at"])
    .executeTakeFirstOrThrow();

  return {
    seasonId: entry.season_id,
    accountId: entry.account_id,
    status: entry.status as SeasonEntryStatus,
    disqualifiedReason: entry.disqualified_reason,
    createdAt: entry.created_at.toISOString(),
  };
}

export async function joinSeason(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly userId: string; readonly now: Date },
): Promise<MeSeasonEntry> {
  try {
    return await db.transaction().execute((trx) => executeJoinSeasonTx(trx, input));
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new SeasonAlreadyJoinedError(input.seasonId);
    }
    throw error;
  }
}

export async function createSeason(
  db: Kysely<DB>,
  input: { readonly write: SeasonWrite; readonly adminUserId: string; readonly now: Date },
): Promise<Season> {
  assertStartsAfterToday(input.write, input.now);
  const row = await db
    .insertInto("seasons")
    .values({
      name: input.write.name,
      market: input.write.market,
      starts_on: input.write.startsOn,
      ends_on: input.write.endsOn,
      account_kind: input.write.accountKind,
      initial_cash: input.write.initialCash,
      rules: JSON.stringify(input.write.rules),
      created_by: input.adminUserId,
      created_at: input.now,
    })
    .returning(SEASON_COLUMNS)
    .executeTakeFirstOrThrow();

  return toSeasonDto(row, input.now);
}

async function assertAccountTermsEditable(
  trx: Transaction<DB>,
  existing: SeasonRow,
  write: SeasonWrite,
): Promise<void> {
  if (
    write.market === existing.market &&
    write.accountKind === existing.account_kind &&
    write.initialCash === existing.initial_cash
  ) {
    return;
  }
  const existingEntry = await trx
    .selectFrom("season_entries")
    .select("user_id")
    .where("season_id", "=", existing.id)
    .limit(1)
    .executeTakeFirst();
  if (existingEntry !== undefined) {
    throw new SeasonLockedError(
      existing.id,
      "market, accountKind and initialCash cannot change after participants have joined",
    );
  }
}

export async function updateSeason(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly write: SeasonWrite; readonly now: Date },
): Promise<Season> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom("seasons")
      .select(SEASON_COLUMNS)
      .where("id", "=", input.seasonId)
      .forUpdate()
      .executeTakeFirst();
    if (existing === undefined) {
      throw new SeasonNotFoundError(input.seasonId);
    }
    const currentStatus = toSeasonDto(existing, input.now).status;
    if (currentStatus !== "upcoming") {
      throw new SeasonLockedError(input.seasonId, `status is ${currentStatus}`);
    }
    assertStartsAfterToday(input.write, input.now);
    await assertAccountTermsEditable(trx, existing, input.write);

    const updated = await trx
      .updateTable("seasons")
      .set({
        name: input.write.name,
        market: input.write.market,
        starts_on: input.write.startsOn,
        ends_on: input.write.endsOn,
        account_kind: input.write.accountKind,
        initial_cash: input.write.initialCash,
        rules: JSON.stringify(input.write.rules),
      })
      .where("id", "=", input.seasonId)
      .returning(SEASON_COLUMNS)
      .executeTakeFirstOrThrow();

    return toSeasonDto(updated, input.now);
  });
}

export async function cancelSeason(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly now: Date },
): Promise<Season> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom("seasons")
      .select(SEASON_COLUMNS)
      .where("id", "=", input.seasonId)
      .forUpdate()
      .executeTakeFirst();
    if (existing === undefined) {
      throw new SeasonNotFoundError(input.seasonId);
    }
    const currentStatus = toSeasonDto(existing, input.now).status;
    if (currentStatus !== "upcoming") {
      throw new SeasonLockedError(input.seasonId, `status is ${currentStatus}`);
    }

    const updated = await trx
      .updateTable("seasons")
      .set({ cancelled_at: input.now })
      .where("id", "=", input.seasonId)
      .returning(SEASON_COLUMNS)
      .executeTakeFirstOrThrow();

    return toSeasonDto(updated, input.now);
  });
}

async function recomputeLatestSeasonStandings(
  trx: Transaction<DB>,
  input: { readonly seasonId: string; readonly disqualifiedUserId: string },
): Promise<void> {
  const latestRow = await trx
    .selectFrom("season_standings")
    .select((eb) => eb.fn.max("date").as("latest_date"))
    .where("season_id", "=", input.seasonId)
    .executeTakeFirst();
  const latestDate = latestRow?.latest_date ?? null;
  if (latestDate === null) return;

  await trx
    .updateTable("season_standings")
    .set({ eligible: false, rank: null })
    .where("season_id", "=", input.seasonId)
    .where("date", "=", latestDate)
    .where("user_id", "=", input.disqualifiedUserId)
    .execute();

  const remaining = await trx
    .selectFrom("season_standings")
    .select(["id", "user_id", "twr", "max_drawdown"])
    .where("season_id", "=", input.seasonId)
    .where("date", "=", latestDate)
    .where("eligible", "=", true)
    .forUpdate()
    .execute();

  // Keep comparator in sync with data/src/gemtrade_data/jobs/season_standings.py:_rank_key
  // (BR-93: highest TWR, smallest abs(max_drawdown), then user_id ascending). A finished-season
  // row anonymised by the BR-05 purge has no user_id and sorts after named rows on a full tie.
  const ordered = [...remaining].sort((left, right) => {
    const twrDiff = Number(right.twr) - Number(left.twr);
    if (twrDiff !== 0) return twrDiff;
    const ddDiff = Math.abs(Number(left.max_drawdown)) - Math.abs(Number(right.max_drawdown));
    if (ddDiff !== 0) return ddDiff;
    return compareUserIds(left.user_id, right.user_id);
  });

  for (const [index, row] of ordered.entries()) {
    await trx
      .updateTable("season_standings")
      .set({ rank: index + 1 })
      .where("id", "=", row.id)
      .execute();
  }
}

function compareUserIds(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left.localeCompare(right);
}

const OPEN_ORDER_STATUSES = ["open", "partially_filled"] as const;

async function cancelOpenOrdersForAccount(
  trx: Transaction<DB>,
  accountId: string,
  now: Date,
): Promise<void> {
  const openOrders = await trx
    .selectFrom("orders")
    .selectAll()
    .where("account_id", "=", accountId)
    .where("status", "in", [...OPEN_ORDER_STATUSES])
    .orderBy("placed_at", "asc")
    .forUpdate()
    .execute();
  for (const order of openOrders) {
    await closeOrder(trx, { order, status: "cancelled", now });
  }
}

export async function disqualifySeasonEntry(
  db: Kysely<DB>,
  input: { readonly seasonId: string; readonly userId: string; readonly reason: string; readonly now: Date },
): Promise<MeSeasonEntry> {
  return db.transaction().execute(async (trx) => {
    const season = await trx
      .selectFrom("seasons")
      .select("id")
      .where("id", "=", input.seasonId)
      .executeTakeFirst();
    if (season === undefined) {
      throw new SeasonNotFoundError(input.seasonId);
    }

    const entry = await trx
      .selectFrom("season_entries")
      .select(["season_id", "account_id", "status", "disqualified_reason", "created_at"])
      .where("season_id", "=", input.seasonId)
      .where("user_id", "=", input.userId)
      .forUpdate()
      .executeTakeFirst();
    if (entry === undefined) {
      throw new SeasonEntryNotFoundError(input.seasonId, input.userId);
    }

    const updated = await trx
      .updateTable("season_entries")
      .set({ status: "disqualified", disqualified_reason: input.reason })
      .where("season_id", "=", input.seasonId)
      .where("user_id", "=", input.userId)
      .returning(["season_id", "account_id", "status", "disqualified_reason", "created_at"])
      .executeTakeFirstOrThrow();

    await lockAccount(trx, entry.account_id);
    await trx
      .updateTable("paper_accounts")
      .set({ status: "frozen" })
      .where("id", "=", entry.account_id)
      .execute();
    await cancelOpenOrdersForAccount(trx, entry.account_id, input.now);

    await recomputeLatestSeasonStandings(trx, {
      seasonId: input.seasonId,
      disqualifiedUserId: input.userId,
    });

    return {
      seasonId: updated.season_id,
      accountId: updated.account_id,
      status: updated.status as SeasonEntryStatus,
      disqualifiedReason: updated.disqualified_reason,
      createdAt: updated.created_at.toISOString(),
    };
  });
}

export async function listAdminSeasonEntries(
  db: Kysely<DB>,
  seasonId: string,
): Promise<AdminSeasonEntry[]> {
  const season = await db
    .selectFrom("seasons")
    .select("id")
    .where("id", "=", seasonId)
    .executeTakeFirst();
  if (season === undefined) {
    throw new SeasonNotFoundError(seasonId);
  }

  const rows = await db
    .selectFrom("season_entries")
    .innerJoin("users", "users.id", "season_entries.user_id")
    .select([
      "season_entries.season_id as seasonId",
      "season_entries.user_id as userId",
      "users.email as email",
      "users.nickname as nickname",
      "season_entries.account_id as accountId",
      "season_entries.status as status",
      "season_entries.disqualified_reason as disqualifiedReason",
      "season_entries.created_at as createdAt",
    ])
    .where("season_entries.season_id", "=", seasonId)
    .orderBy("season_entries.created_at", "asc")
    .execute();

  return rows.map((row) => ({
    seasonId: row.seasonId,
    userId: row.userId,
    email: row.email,
    nickname: row.nickname,
    accountId: row.accountId,
    status: row.status as SeasonEntryStatus,
    disqualifiedReason: row.disqualifiedReason,
    createdAt: row.createdAt.toISOString(),
  }));
}
