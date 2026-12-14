import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { PerformanceResult, Problem } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const FIXTURE_DDL_PATH = fileURLToPath(
  new URL("../../test-fixtures/gold-benchmark-daily.sql", import.meta.url),
);

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@performance-test.example";
const BASE_TIME_ISO = "2030-06-15T08:00:00.000Z";
const PERFORMANCE_PATH = "/performance";

const INITIAL_CASH_BASE = 500_000_000;
const INITIAL_CASH_DERIVATIVES = 200_000_000;
const BASE_NORMALIZED = 100;
const INITIAL_CASH_INTERNATIONAL = 1_000_000;
const SP500_SYMBOL = "GSPC.US";
const US_TEST_SYMBOL = "PERFTEST.US";
const FX_TEST_TS = "2030-06-01T00:00:00Z";
const INTL_NAV_START = 1_000_000;
const INTL_NAV_END = 1_100_000;
const INTL_DAILY_PNL = 100_000;
const INTL_POSITIONS_VALUE = 200_000;
const INTL_CASH_VALUE = 150_000;
const INTL_USD_ALLOCATION = 300_000;
const INTL_EUR_ALLOCATION = 50_000;
const INTL_BENCHMARK_DAY2 = 102;
const WEEKEND_PORTFOLIO_SAT = 101;
const WEEKEND_BENCHMARK_TUE = 104;
const WK_NAV_FRI = 1_000_000;
const WK_NAV_WEEKEND = 1_010_000;
const WEEKEND_BENCHMARK = [BASE_NORMALIZED, INTL_BENCHMARK_DAY2, WEEKEND_BENCHMARK_TUE];
const WEEKEND_LATEST_NAV = 1_030_000;
const WEEKEND_TUE_PNL = 20_000;
const INTL_PORTFOLIO_DAY2 = 110;
const PRECISION_DIGITS = 6;

const DATE = {
  may20: "2030-05-20",
  jun03: "2030-06-03",
  jun04: "2030-06-04",
  jun05: "2030-06-05",
  jun06: "2030-06-06",
  jun10: "2030-06-10",
} as const;

const EXPECTED = {
  twoPoints: 2,
  threePoints: 3,
  norm105: 105,
  norm110: 110,
  norm115: 115,
  norm120: 120,
  norm121: 121,
  twr15Pct: 0.15,
  twr20Pct: 0.2,
  twr21Pct: 0.21,
  alpha11Pct: 0.11,
} as const;

const HTTP = {
  ok: 200,
  unauthorized: 401,
  forbidden: 403,
  serviceUnavailable: 503,
} as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

interface SeedUser {
  readonly id: string;
  readonly cookie: string;
}

interface NavSeedRow {
  readonly accountId: string;
  readonly date: string;
  readonly nav: number;
  readonly netFlow: number;
  readonly twrIndex: number;
  readonly currency?: string;
}

interface BenchmarkSeedRow {
  readonly symbol: string;
  readonly date: string;
  readonly close: number;
}

async function createBenchmarkFixture(): Promise<void> {
  const ddl = await readFile(FIXTURE_DDL_PATH, "utf8");
  await sql`CREATE SCHEMA IF NOT EXISTS gold`.execute(db);
  await sql`DROP TABLE IF EXISTS gold.benchmark_daily`.execute(db);
  await sql.raw(ddl).execute(db);
}

async function dropBenchmarkFixture(): Promise<void> {
  await sql`DROP TABLE IF EXISTS gold.benchmark_daily`.execute(db);
}

async function insertBenchmarkRows(rows: readonly BenchmarkSeedRow[]): Promise<void> {
  if (rows.length === 0) return;
  const tuples = rows.map((row) => sql`(${row.symbol}, ${row.date}::date, ${row.close})`);
  await sql`
    INSERT INTO gold.benchmark_daily (symbol, date, close)
    VALUES ${sql.join(tuples)}
  `.execute(db);
}

async function createUser(name: string, emailVerified: boolean): Promise<SeedUser> {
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
  const token = `${name}-performance-session-token`;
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
  return { id: created.id, cookie: `gt_session=${token}` };
}

async function createAccount(input: {
  readonly userId: string;
  readonly kind: "base" | "derivatives" | "international";
  readonly status?: "active" | "closed";
  readonly periodNo?: number;
}): Promise<string> {
  const initialCash = {
    base: INITIAL_CASH_BASE,
    derivatives: INITIAL_CASH_DERIVATIVES,
    international: INITIAL_CASH_INTERNATIONAL,
  }[input.kind];
  const status = input.status ?? "active";
  const row = await db
    .insertInto("paper_accounts")
    .values({
      user_id: input.userId,
      kind: input.kind,
      status,
      closed_at: status === "closed" ? clock.now() : null,
      purpose: "personal",
      period_no: input.periodNo ?? 1,
      initial_cash: initialCash,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function insertNavRows(rows: readonly NavSeedRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insertInto("portfolio_nav_daily")
    .values(
      rows.map((row) => ({
        account_id: row.accountId,
        date: row.date,
        currency: row.currency ?? "VND",
        cash: row.nav,
        market_value: 0,
        nav: row.nav,
        net_flow: row.netFlow,
        twr_index: row.twrIndex,
      })),
    )
    .execute();
}

async function getPerformance(queryString: string, cookie?: string) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (cookie !== undefined) headers["cookie"] = cookie;
  const suffix = queryString.length > 0 ? `?${queryString}` : "";
  return app.inject({
    method: "GET",
    url: `${API_PREFIX}${PERFORMANCE_PATH}${suffix}`,
    headers,
  });
}

async function insertUsBars(
  bars: readonly { readonly symbol: string; readonly date: string; readonly close: number }[],
): Promise<void> {
  for (const bar of bars) {
    await sql`
      INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
      VALUES (${bar.symbol}, ${bar.date}::date, ${bar.close}, ${bar.close}, ${bar.close}, ${bar.close}, 1, 'test')
      ON CONFLICT (symbol, date) DO UPDATE SET close = EXCLUDED.close
    `.execute(db);
  }
}

async function seedUsMarketData(): Promise<void> {
  await sql`
    INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status, market, currency)
    VALUES (${SP500_SYMBOL}, 'INDEX', 'S&P 500', 'index', 2, 'listed', 'us', 'USD'),
           (${US_TEST_SYMBOL}, 'NASDAQ', 'Perf Test', 'stock', 2, 'listed', 'us', 'USD')
    ON CONFLICT (symbol) DO NOTHING
  `.execute(db);
  const bars = [
    { symbol: SP500_SYMBOL, date: DATE.jun03, close: 500_000 },
    { symbol: SP500_SYMBOL, date: DATE.jun04, close: 510_000 },
    { symbol: US_TEST_SYMBOL, date: DATE.jun04, close: 20_000 },
  ];
  await insertUsBars(bars);
  await sql`INSERT INTO fx_rates (pair, ts, rate, source) VALUES ('EURUSD', ${FX_TEST_TS}::timestamptz, 1.25, 'test')
            ON CONFLICT (pair, ts) DO UPDATE SET rate = EXCLUDED.rate`.execute(db);
}

async function cleanUsMarketData(): Promise<void> {
  await sql`DELETE FROM ohlcv_1d WHERE symbol IN (${SP500_SYMBOL}, ${US_TEST_SYMBOL}) AND date >= '2030-01-01'`.execute(db);
  await sql`DELETE FROM instruments WHERE symbol = ${US_TEST_SYMBOL}`.execute(db);
  await sql`DELETE FROM fx_rates WHERE ts = ${FX_TEST_TS}::timestamptz AND source = 'test'`.execute(db);
}

async function cleanUp(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await cleanUsMarketData();
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await redis.flushdb();
  clock = new FakeClock(new Date(BASE_TIME_ISO));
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

beforeEach(async () => {
  await cleanUp();
  await createBenchmarkFixture();
});

afterAll(async () => {
  await cleanUp();
  await dropBenchmarkFixture();
  await app.close();
  await redis.flushdb();
  await redis.quit();
  await closeDb(db);
});

describe("GET /performance normalization", () => {
  it("normalizes portfolio and benchmark to 100 on the first day of the range and computes metrics", async () => {
    const user = await createUser("perf-norm", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });

    // Day 1: 100M, Day 2: +10% (110M, flow 0), Day 3: +10M deposit + 10% gain -> (131 - 10)/110 - 1 = 0.1
    await insertNavRows([
      { accountId: baseAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: baseAccountId, date: DATE.jun04, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      {
        accountId: baseAccountId,
        date: DATE.jun05,
        nav: 131_000_000,
        netFlow: 10_000_000,
        twrIndex: 1.21,
      },
    ]);
    await insertBenchmarkRows([
      { symbol: "VNINDEX", date: DATE.jun03, close: 1200 },
      { symbol: "VNINDEX", date: DATE.jun04, close: 1260 },
      { symbol: "VNINDEX", date: DATE.jun05, close: 1320 },
    ]);

    const response = await getPerformance("account=base&range=1m&benchmark=VNINDEX", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();

    expect(body.currency).toBe("VND");
    expect(body.range).toBe("1m");
    expect(body.from).toBe(DATE.jun03);
    expect(body.to).toBe(DATE.jun05);
    expect(body.series).toHaveLength(EXPECTED.threePoints);
    expect(body.series[0]).toEqual({
      date: DATE.jun03,
      portfolio: BASE_NORMALIZED,
      benchmark: BASE_NORMALIZED,
    });
    expect(body.series[1]?.portfolio).toBeCloseTo(EXPECTED.norm110, PRECISION_DIGITS);
    expect(body.series[1]?.benchmark).toBeCloseTo(EXPECTED.norm105, PRECISION_DIGITS);
    expect(body.series[2]?.portfolio).toBeCloseTo(EXPECTED.norm121, PRECISION_DIGITS);
    expect(body.series[2]?.benchmark).toBeCloseTo(EXPECTED.norm110, PRECISION_DIGITS);
    expect(body.metrics.twr).toBeCloseTo(EXPECTED.twr21Pct, PRECISION_DIGITS);
    expect(body.metrics.maxDrawdown).toBeCloseTo(0, PRECISION_DIGITS);
    expect(body.metrics.alpha).toBeCloseTo(EXPECTED.alpha11Pct, PRECISION_DIGITS);
    expect(body.metrics.beta).toBeNull();
  });
});

describe("GET /performance ranges", () => {
  it("slices range=1w to the last 7 calendar days relative to latest NAV date and re-normalizes to 100", async () => {
    const user = await createUser("perf-1w", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });

    await insertNavRows([
      { accountId: baseAccountId, date: DATE.may20, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: baseAccountId, date: DATE.jun03, nav: 120_000_000, netFlow: 0, twrIndex: 1.2 },
      { accountId: baseAccountId, date: DATE.jun06, nav: 126_000_000, netFlow: 0, twrIndex: 1.26 },
      { accountId: baseAccountId, date: DATE.jun10, nav: 132_000_000, netFlow: 0, twrIndex: 1.32 },
    ]);
    await insertBenchmarkRows([
      { symbol: "VNINDEX", date: DATE.may20, close: 1000 },
      { symbol: "VNINDEX", date: DATE.jun03, close: 1200 },
      { symbol: "VNINDEX", date: DATE.jun06, close: 1230 },
      { symbol: "VNINDEX", date: DATE.jun10, close: 1260 },
    ]);

    const response = await getPerformance("account=base&range=1w&benchmark=VNINDEX", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();

    expect(body.range).toBe("1w");
    expect(body.from).toBe(DATE.jun03);
    expect(body.to).toBe(DATE.jun10);
    expect(body.series.map((point) => point.date)).toEqual([DATE.jun03, DATE.jun06, DATE.jun10]);
    expect(body.series[0]).toEqual({
      date: DATE.jun03,
      portfolio: BASE_NORMALIZED,
      benchmark: BASE_NORMALIZED,
    });
    expect(body.series[2]?.portfolio).toBeCloseTo(EXPECTED.norm110, PRECISION_DIGITS);
    expect(body.series[2]?.benchmark).toBeCloseTo(EXPECTED.norm105, PRECISION_DIGITS);
  });
});

describe("GET /performance combined accounts", () => {
  it("sums active base and derivatives NAV and net_flow for account=combined and ignores closed accounts", async () => {
    const user = await createUser("perf-comb", true);
    const closedBaseId = await createAccount({
      userId: user.id,
      kind: "base",
      status: "closed",
      periodNo: 1,
    });
    const activeBaseId = await createAccount({
      userId: user.id,
      kind: "base",
      status: "active",
      periodNo: 2,
    });
    const activeDerivId = await createAccount({
      userId: user.id,
      kind: "derivatives",
      status: "active",
      periodNo: 1,
    });

    await insertNavRows([
      { accountId: closedBaseId, date: DATE.jun03, nav: 999_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: activeBaseId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: activeBaseId, date: DATE.jun04, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      { accountId: activeDerivId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      {
        accountId: activeDerivId,
        date: DATE.jun04,
        nav: 140_000_000,
        netFlow: 10_000_000,
        twrIndex: 1.3,
      },
    ]);
    await insertBenchmarkRows([
      { symbol: "VN30", date: DATE.jun03, close: 1300 },
      { symbol: "VN30", date: DATE.jun04, close: 1365 },
    ]);

    const response = await getPerformance("account=combined&range=all&benchmark=VN30", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();

    expect(body.series).toHaveLength(EXPECTED.twoPoints);
    expect(body.series[0]?.portfolio).toBe(BASE_NORMALIZED);
    expect(body.series[1]?.portfolio).toBeCloseTo(EXPECTED.norm120, PRECISION_DIGITS);
    expect(body.metrics.twr).toBeCloseTo(EXPECTED.twr20Pct, PRECISION_DIGITS);
  });
});

describe("GET /performance combined carry-forward", () => {
  it("carries forward the latest NAV with net_flow=0 when an active account is missing a date", async () => {
    const user = await createUser("perf-carry", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });
    const derivAccountId = await createAccount({ userId: user.id, kind: "derivatives" });

    // Day 1: base 100M + deriv 100M = 200M
    // Day 2: base 110M + deriv missing (carry forward 100M, netFlow 0) = 210M -> +5% (105)
    // Day 3: base 110M + deriv 120M = 230M -> cumulative +15% (115)
    await insertNavRows([
      { accountId: baseAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: baseAccountId, date: DATE.jun04, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      { accountId: baseAccountId, date: DATE.jun05, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      { accountId: derivAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: derivAccountId, date: DATE.jun05, nav: 120_000_000, netFlow: 0, twrIndex: 1.2 },
    ]);
    await insertBenchmarkRows([
      { symbol: "VN30", date: DATE.jun03, close: 1300 },
      { symbol: "VN30", date: DATE.jun04, close: 1300 },
      { symbol: "VN30", date: DATE.jun05, close: 1300 },
    ]);

    const response = await getPerformance("account=combined&range=all&benchmark=VN30", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();

    expect(body.series).toHaveLength(EXPECTED.threePoints);
    expect(body.series[0]?.portfolio).toBe(BASE_NORMALIZED);
    expect(body.series[1]?.portfolio).toBeCloseTo(EXPECTED.norm105, PRECISION_DIGITS);
    expect(body.series[2]?.portfolio).toBeCloseTo(EXPECTED.norm115, PRECISION_DIGITS);
    expect(body.metrics.twr).toBeCloseTo(EXPECTED.twr15Pct, PRECISION_DIGITS);
    expect(body.metrics.maxDrawdown).toBeCloseTo(0, PRECISION_DIGITS);
  });
});

describe("GET /performance combined late-starting account", () => {
  it("excludes an account from combined NAV on dates before its series begins", async () => {
    const user = await createUser("perf-late-start", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });
    const derivAccountId = await createAccount({ userId: user.id, kind: "derivatives" });

    // Day 1: base 100M only (derivatives has not started yet)
    // Day 2: base 110M + deriv 100M (netFlow 100M) = 210M -> (210 - 100)/100 - 1 = +10% (110)
    // Day 3: base 110M + deriv 121M = 231M -> 231/210 - 1 = +10% -> cumulative +21% (121)
    await insertNavRows([
      { accountId: baseAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: baseAccountId, date: DATE.jun04, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      { accountId: baseAccountId, date: DATE.jun05, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      {
        accountId: derivAccountId,
        date: DATE.jun04,
        nav: 100_000_000,
        netFlow: 100_000_000,
        twrIndex: 1,
      },
      { accountId: derivAccountId, date: DATE.jun05, nav: 121_000_000, netFlow: 0, twrIndex: 1.21 },
    ]);
    await insertBenchmarkRows([
      { symbol: "VN30", date: DATE.jun03, close: 1300 },
      { symbol: "VN30", date: DATE.jun04, close: 1300 },
      { symbol: "VN30", date: DATE.jun05, close: 1300 },
    ]);

    const response = await getPerformance("account=combined&range=all&benchmark=VN30", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();

    expect(body.series).toHaveLength(EXPECTED.threePoints);
    expect(body.series[0]?.portfolio).toBe(BASE_NORMALIZED);
    expect(body.series[1]?.portfolio).toBeCloseTo(EXPECTED.norm110, PRECISION_DIGITS);
    expect(body.series[2]?.portfolio).toBeCloseTo(EXPECTED.norm121, PRECISION_DIGITS);
    expect(body.metrics.twr).toBeCloseTo(EXPECTED.twr21Pct, PRECISION_DIGITS);
    expect(body.metrics.maxDrawdown).toBeCloseTo(0, PRECISION_DIGITS);
  });
});

describe("GET /performance benchmark gaps", () => {
  it("sets benchmark to null on dates missing from gold.benchmark_daily", async () => {
    const user = await createUser("perf-gap", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });

    await insertNavRows([
      { accountId: baseAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: baseAccountId, date: DATE.jun04, nav: 105_000_000, netFlow: 0, twrIndex: 1.05 },
      { accountId: baseAccountId, date: DATE.jun05, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
    ]);
    await insertBenchmarkRows([
      { symbol: "HNXINDEX", date: DATE.jun03, close: 200 },
      { symbol: "HNXINDEX", date: DATE.jun05, close: 210 },
    ]);

    const response = await getPerformance("account=base&range=1m&benchmark=HNXINDEX", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();

    expect(body.series[0]?.benchmark).toBe(BASE_NORMALIZED);
    expect(body.series[1]?.benchmark).toBeNull();
    expect(body.series[2]?.benchmark).toBeCloseTo(EXPECTED.norm105, PRECISION_DIGITS);
  });
});

describe("GET /performance empty state and errors", () => {
  it("returns 200 with empty series and null metrics when the user has no NAV rows yet", async () => {
    const user = await createUser("perf-empty", true);

    const response = await getPerformance("", user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json<PerformanceResult>()).toEqual({
      currency: "VND",
      range: "1m",
      from: null,
      to: null,
      series: [],
      metrics: {
        twr: null,
        maxDrawdown: null,
        volatility: null,
        sharpe: null,
        beta: null,
        alpha: null,
      },
    });
  });

  it("returns 503 PERFORMANCE_DATA_MISSING when gold.benchmark_daily table does not exist", async () => {
    const user = await createUser("perf-missing", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });
    await insertNavRows([
      { accountId: baseAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
    ]);
    await dropBenchmarkFixture();

    const response = await getPerformance("", user.cookie);
    expect(response.statusCode).toBe(HTTP.serviceUnavailable);
    expect(response.json<Problem>().code).toBe("PERFORMANCE_DATA_MISSING");
  });
});

describe("GET /performance user isolation and auth", () => {
  it("isolates NAV data per user so another user cannot see this user's NAV", async () => {
    const owner = await createUser("perf-owner", true);
    const other = await createUser("perf-other", true);
    const ownerAccountId = await createAccount({ userId: owner.id, kind: "base" });

    await insertNavRows([
      { accountId: ownerAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: ownerAccountId, date: DATE.jun04, nav: 120_000_000, netFlow: 0, twrIndex: 1.2 },
    ]);
    await insertBenchmarkRows([
      { symbol: "VNINDEX", date: DATE.jun03, close: 1200 },
      { symbol: "VNINDEX", date: DATE.jun04, close: 1212 },
    ]);

    const otherResponse = await getPerformance("account=base&range=all", other.cookie);
    expect(otherResponse.statusCode).toBe(HTTP.ok);
    expect(otherResponse.json<PerformanceResult>().series).toEqual([]);
  });

  it("rejects unauthenticated requests with 401 and unverified users with 403", async () => {
    const unauth = await getPerformance("");
    expect(unauth.statusCode).toBe(HTTP.unauthorized);

    const unverified = await createUser("perf-unverified", false);
    const forbidden = await getPerformance("", unverified.cookie);
    expect(forbidden.statusCode).toBe(HTTP.forbidden);
    expect(forbidden.json<Problem>().code).toBe("EMAIL_NOT_VERIFIED");
  });
});

describe("GET /performance accountId scope", () => {
  it("returns only the named account's NAV and ignores the account kind filter", async () => {
    const user = await createUser("perf-scope", true);
    const baseAccountId = await createAccount({ userId: user.id, kind: "base" });
    const derivAccountId = await createAccount({ userId: user.id, kind: "derivatives" });
    await insertNavRows([
      { accountId: baseAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: baseAccountId, date: DATE.jun04, nav: 110_000_000, netFlow: 0, twrIndex: 1.1 },
      { accountId: derivAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: derivAccountId, date: DATE.jun04, nav: 120_000_000, netFlow: 0, twrIndex: 1.2 },
    ]);
    await insertBenchmarkRows([
      { symbol: "VNINDEX", date: DATE.jun03, close: 1200 },
      { symbol: "VNINDEX", date: DATE.jun04, close: 1212 },
    ]);

    const response = await getPerformance(`account=base&range=all&accountId=${derivAccountId}`, user.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();
    expect(body.series).toHaveLength(EXPECTED.twoPoints);
    expect(body.series[1]?.portfolio).toBeCloseTo(EXPECTED.norm120, PRECISION_DIGITS);
    expect(body.metrics.twr).toBeCloseTo(EXPECTED.twr20Pct, PRECISION_DIGITS);
  });

  it("returns an empty series when accountId belongs to another user", async () => {
    const owner = await createUser("perf-scope-owner", true);
    const intruder = await createUser("perf-scope-intruder", true);
    const ownerAccountId = await createAccount({ userId: owner.id, kind: "base" });
    await insertNavRows([
      { accountId: ownerAccountId, date: DATE.jun03, nav: 100_000_000, netFlow: 0, twrIndex: 1 },
      { accountId: ownerAccountId, date: DATE.jun04, nav: 120_000_000, netFlow: 0, twrIndex: 1.2 },
    ]);
    await insertBenchmarkRows([
      { symbol: "VNINDEX", date: DATE.jun03, close: 1200 },
      { symbol: "VNINDEX", date: DATE.jun04, close: 1212 },
    ]);

    const response = await getPerformance(`range=all&accountId=${ownerAccountId}`, intruder.cookie);
    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.json<PerformanceResult>().series).toEqual([]);
  });
});

async function seedInternationalAccount(userId: string): Promise<string> {
  await seedUsMarketData();
  const accountId = await createAccount({ userId, kind: "international" });
  await insertNavRows([
    { accountId, date: DATE.jun04, nav: INTL_NAV_START, netFlow: INTL_NAV_START, twrIndex: 1, currency: "USD" },
    { accountId, date: DATE.jun05, nav: INTL_NAV_END, netFlow: 0, twrIndex: 1.1, currency: "USD" },
  ]);
  await db
    .insertInto("wallet_balances")
    .values([
      { account_id: accountId, currency: "USD", available: 100_000, held: 0 },
      { account_id: accountId, currency: "EUR", available: 40_000, held: 0 },
    ])
    .execute();
  await db
    .insertInto("positions")
    .values({
      account_id: accountId,
      symbol: US_TEST_SYMBOL,
      qty_available: 10,
      qty_held: 0,
      qty_pending: 0,
      avg_cost: 19_000,
    })
    .execute();
  return accountId;
}

describe("GET /performance international account (BR-198)", () => {
  it("returns USD NAV normalized against the S&P 500 with the USD note", async () => {
    const user = await createUser("perf-intl", true);
    await seedInternationalAccount(user.id);

    const response = await getPerformance("account=international&range=all", user.cookie);

    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();
    expect(body.currency).toBe("USD");
    // Row D is priced on the latest US session before D: Jun 4 -> Jun 3 bar, Jun 5 -> Jun 4 bar.
    expect(body.series.map((point) => point.date)).toEqual([DATE.jun04, DATE.jun05]);
    expect(body.series[0]?.benchmark).toBe(BASE_NORMALIZED);
    expect(body.series[1]?.benchmark).toBeCloseTo(INTL_BENCHMARK_DAY2, PRECISION_DIGITS);
    expect(body.series[1]?.portfolio).toBeCloseTo(INTL_PORTFOLIO_DAY2, PRECISION_DIGITS);
    expect(body.international?.benchmarkNote).toBe("S&P 500 tính bằng USD");
    expect(body.international?.navUsdCents).toBe(INTL_NAV_END);
    expect(body.international?.dailyPnlUsdCents).toBe(INTL_DAILY_PNL);
  });

  it("allocates by market and currency using latest closes and FX (40000 EUR cents at 1.25)", async () => {
    const user = await createUser("perf-intl-alloc", true);
    await seedInternationalAccount(user.id);

    const response = await getPerformance("account=international&range=all", user.cookie);

    const international = response.json<PerformanceResult>().international;
    expect(international?.allocationByMarket).toEqual([
      { key: "us", valueUsdCents: INTL_POSITIONS_VALUE },
      { key: "cash", valueUsdCents: INTL_CASH_VALUE },
    ]);
    expect(international?.allocationByCurrency).toEqual([
      { key: "USD", valueUsdCents: INTL_USD_ALLOCATION },
      { key: "EUR", valueUsdCents: INTL_EUR_ALLOCATION },
    ]);
  });

});

describe("GET /performance international sessions", () => {
  it("keeps one point per US session across a weekend with no zero-return days", async () => {
    await seedUsMarketData();
    await insertUsBars([
      { symbol: SP500_SYMBOL, date: "2030-06-06", close: 500_000 },
      { symbol: SP500_SYMBOL, date: "2030-06-07", close: 510_000 },
      { symbol: SP500_SYMBOL, date: "2030-06-10", close: 520_000 },
    ]);
    const user = await createUser("perf-intl-weekend", true);
    const accountId = await createAccount({ userId: user.id, kind: "international" });
    const nav = (date: string, value: number, netFlow = 0) => ({
      accountId,
      date,
      nav: value,
      netFlow,
      twrIndex: 1,
      currency: "USD",
    });
    await insertNavRows([
      nav("2030-06-07", WK_NAV_FRI, WK_NAV_FRI),
      nav("2030-06-08", WK_NAV_WEEKEND),
      nav("2030-06-09", WK_NAV_WEEKEND),
      nav("2030-06-10", WK_NAV_WEEKEND),
      nav("2030-06-11", WEEKEND_LATEST_NAV),
    ]);

    const response = await getPerformance("account=international&range=all", user.cookie);

    const body = response.json<PerformanceResult>();
    expect(body.series.map((point) => point.date)).toEqual(["2030-06-07", "2030-06-08", "2030-06-11"]);
    expect(body.series.map((point) => point.benchmark)).toEqual(WEEKEND_BENCHMARK);
    expect(body.series[1]?.portfolio).toBeCloseTo(WEEKEND_PORTFOLIO_SAT, PRECISION_DIGITS);
    expect(body.international?.navUsdCents).toBe(WEEKEND_LATEST_NAV);
    expect(body.international?.dailyPnlUsdCents).toBe(WEEKEND_TUE_PNL);
  });
});

describe("GET /performance international scope", () => {
  it("resolves the international scope from accountId and does not need gold.benchmark_daily", async () => {
    await seedUsMarketData();
    await dropBenchmarkFixture();
    const user = await createUser("perf-intl-id", true);
    const accountId = await createAccount({ userId: user.id, kind: "international" });

    const response = await getPerformance(`accountId=${accountId}&range=all`, user.cookie);

    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<PerformanceResult>();
    expect(body.currency).toBe("USD");
    expect(body.series).toEqual([]);
    expect(body.international?.allocationByMarket).toEqual([]);
  });

  it("omits the international block for VN accounts", async () => {
    const user = await createUser("perf-vn-only", true);
    const accountId = await createAccount({ userId: user.id, kind: "base" });
    await insertNavRows([
      { accountId, date: DATE.jun03, nav: INITIAL_CASH_BASE, netFlow: 0, twrIndex: 1 },
    ]);
    await insertBenchmarkRows([{ symbol: "VNINDEX", date: DATE.jun03, close: 1200 }]);

    const response = await getPerformance("range=all", user.cookie);

    expect(response.json<PerformanceResult>().international).toBeUndefined();
  });
});
