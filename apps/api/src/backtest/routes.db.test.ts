import {
  BACKTEST_DAILY_RUNS,
  BACKTEST_DISCLAIMER,
  BACKTEST_KEEP_RESULTS,
  BACKTEST_MAX_SYMBOLS,
  type BacktestCreateResponse,
  type BacktestMetrics,
  type BacktestResult,
  type BacktestRunDetail,
  type BacktestRunList,
  type Problem,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import {
  createGoldSnapshotFixture,
  dropGoldSnapshotFixture,
  insertHistorySnapshotRows,
  insertSnapshotRows,
  type SnapshotRowInput,
} from "../screener/test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@backtest-routes-test.example";
const BACKTESTS_PATH = "/backtests";

// 2030-05-06T16:59:59Z is 2030-05-06 23:59:59 +07 (end of VN day 2030-05-06).
const VN_DAY1_END_ISO = "2030-05-06T16:59:59.000Z";
// 2030-05-06T17:00:01Z is 2030-05-07 00:00:01 +07 (start of VN day 2030-05-07).
const VN_DAY2_START_ISO = "2030-05-06T17:00:01.000Z";
const ADVANCE_TO_NEXT_VN_DAY_MS = 2_000;
const ADVANCE_STEP_MS = 1_000;

const FROM_DATE = "2030-01-02";
const TO_DATE = "2030-04-30";
const LIVE_SNAPSHOT_DATE = "2030-05-05";

const SYMBOL_PREFIX = "BKTT";
const SYMBOL = {
  stockA: `${SYMBOL_PREFIX}A1`,
  stockB: `${SYMBOL_PREFIX}B1`,
  etf: `${SYMBOL_PREFIX}ETF1`,
  futures: `${SYMBOL_PREFIX}F1M`,
  cw: `${SYMBOL_PREFIX}CW1`,
  unknown: `${SYMBOL_PREFIX}NOPE`,
} as const;

const PRICE_SCALE_STOCK = 2;
const PRICE_SCALE_FUTURES = 1;
const DUMMY_UUID = "0195f76e-1234-7000-8000-000000000088";
const BULK_STOCK_COUNT = 105;
const EXTRA_RUNS_OVER_KEEP = 2;
const SECOND_TO_LAST_OFFSET = 2;
const PAD_WIDTH = 3;
const CAP_BASE = 1_000_000_000;
const PE_FILTER_LIMIT = 15;

const HTTP = {
  ok: 200,
  accepted: 202,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  unprocessableEntity: 422,
  tooManyRequests: 429,
  serviceUnavailable: 503,
} as const;

const SAMPLE_ENTRY = [
  {
    left: { kind: "indicator", params: { id: "rsi", n: 14 } },
    op: "<",
    right: { kind: "const", value: 30 },
  },
] as const;

const SAMPLE_SCREEN_QUERY = {
  conditions: [{ field: "pe", op: "lt", value: PE_FILTER_LIMIT }],
  sort: { field: "symbol", direction: "asc" },
  columns: ["pe"],
} as const;

const SAMPLE_METRICS: BacktestMetrics = {
  twr: 0.12,
  maxDrawdown: -0.06,
  volatility: 0.18,
  sharpe: 1.4,
  beta: 0.9,
  alpha: 0.04,
  winRate: 0.6,
  avgTradePnl: 12_000_000,
  tradeCount: 5,
};

const SAMPLE_RESULT: BacktestResult = {
  equity: [
    { date: FROM_DATE, equity: 1_000_000_000, benchmark: 1_000_000_000 },
    { date: TO_DATE, equity: 1_120_000_000, benchmark: 1_080_000_000 },
  ],
  trades: [
    {
      symbol: SYMBOL.stockA,
      entryDate: "2030-01-10",
      exitDate: "2030-02-10",
      entryPrice: 50_000,
      exitPrice: 56_000,
      quantity: 1_000,
      pnl: 5_850_000,
      pnlPct: 0.117,
      fee: 94_000,
      tax: 56_000,
      exitReason: "take_profit",
    },
  ],
  metrics: SAMPLE_METRICS,
  disclaimer: BACKTEST_DISCLAIMER,
};

const SEED_INSTRUMENTS = [
  { symbol: SYMBOL.stockA, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.stockB, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.etf, exchange: "HOSE", kind: "etf", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.futures, exchange: "HNX", kind: "future", price_scale: PRICE_SCALE_FUTURES, status: "listed" },
  { symbol: SYMBOL.cw, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_STOCK, status: "listed" },
] as const;

const LIVE_SNAPSHOT_ROWS: readonly SnapshotRowInput[] = [
  {
    as_of: LIVE_SNAPSHOT_DATE,
    symbol: SYMBOL.stockA,
    exchange: "HOSE",
    kind: "stock",
    price_date: LIVE_SNAPSHOT_DATE,
    price: 50_000,
    issue_shares: 1_000_000,
    market_cap: 50_000_000_000,
    eps_ttm: 5_000, // PE = 10 (< 15)
  },
  {
    as_of: LIVE_SNAPSHOT_DATE,
    symbol: SYMBOL.stockB,
    exchange: "HOSE",
    kind: "stock",
    price_date: LIVE_SNAPSHOT_DATE,
    price: 100_000,
    issue_shares: 1_000_000,
    market_cap: 100_000_000_000,
    eps_ttm: 5_000, // PE = 20 (>= 15)
  },
];

const HISTORY_SNAPSHOT_ROWS: readonly SnapshotRowInput[] = [
  {
    as_of: FROM_DATE,
    symbol: SYMBOL.stockB,
    exchange: "HOSE",
    kind: "stock",
    price_date: FROM_DATE,
    price: 40_000,
    issue_shares: 1_000_000,
    market_cap: 40_000_000_000,
    eps_ttm: 5_000, // PE = 8 (< 15)
  },
];

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;
let clock: FakeClock;

interface CallOptions {
  readonly body?: object;
  readonly cookie?: string;
}

interface TestUser {
  readonly id: string;
  readonly cookie: string;
}

async function call(method: InjectOptions["method"], path: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { origin: APP_ORIGIN };
  if (options.cookie !== undefined) headers["cookie"] = options.cookie;
  return app.inject({
    method,
    url: `${API_PREFIX}${path}`,
    headers,
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

async function createUser(name: string, emailVerified: boolean): Promise<TestUser> {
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
  const token = `${name}-backtest-token`;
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

async function insertWatchlist(userId: string, name: string, symbols: readonly string[]): Promise<string> {
  const list = await db
    .insertInto("watchlists")
    .values({
      user_id: userId,
      name,
      created_at: clock.now(),
      updated_at: clock.now(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (symbols.length > 0) {
    await db
      .insertInto("watchlist_items")
      .values(symbols.map((symbol, index) => ({ watchlist_id: list.id, symbol, position: index })))
      .execute();
  }
  return list.id;
}

async function insertSavedScreen(userId: string, name: string, query: object = SAMPLE_SCREEN_QUERY): Promise<string> {
  const screen = await db
    .insertInto("saved_screens")
    .values({
      user_id: userId,
      name,
      query: JSON.stringify(query),
      notify_on_change: false,
      created_at: clock.now(),
      updated_at: clock.now(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return screen.id;
}

function buildSpec(universe: object, overrides: { readonly from?: string; readonly to?: string } = {}) {
  return {
    universe,
    from: overrides.from ?? FROM_DATE,
    to: overrides.to ?? TO_DATE,
    entry: SAMPLE_ENTRY,
  };
}

async function cleanUpRecords(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
}

async function seedFixture(): Promise<void> {
  await cleanUpRecords();
  await createGoldSnapshotFixture(db);
  await db.insertInto("instruments").values([...SEED_INSTRUMENTS]).execute();
  await insertSnapshotRows(db, LIVE_SNAPSHOT_ROWS);
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
});

beforeEach(async () => {
  await seedFixture();
  await redis.flushdb();
  clock = new FakeClock(new Date(VN_DAY1_END_ISO));
  app = buildApp({
    db,
    redis,
    subscriber: inertSubscriber(),
    mailer: new FakeMailer(),
    clock: clock.now,
    appOrigin: APP_ORIGIN,
  });
  await app.ready();
});

afterEach(async () => {
  await app?.close();
});

afterAll(async () => {
  try {
    await dropGoldSnapshotFixture(db);
    await cleanUpRecords();
  } finally {
    await redis.quit();
    await closeDb(db);
  }
});

async function seedBacktestRuns(userId: string, count: number): Promise<string[]> {
  const insertedIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    clock.advance(ADVANCE_STEP_MS);
    const isLatest = index === count - 1;
    const inserted = await db
      .insertInto("backtest_runs")
      .values({
        user_id: userId,
        spec: JSON.stringify(buildSpec({ kind: "symbol", symbol: SYMBOL.stockA })),
        resolved_symbols: [SYMBOL.stockA],
        warnings: [],
        status: isLatest ? "done" : "queued",
        created_at: clock.now(),
        started_at: isLatest ? clock.now() : null,
        finished_at: isLatest ? clock.now() : null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    insertedIds.push(inserted.id);
  }
  return insertedIds;
}

describe("Backtest API auth and rate limits", () => {
  it("requires authentication and verified email on all backtest endpoints", async () => {
    const unauthPost = await call("POST", BACKTESTS_PATH, {
      body: buildSpec({ kind: "symbol", symbol: SYMBOL.stockA }),
    });
    expect(unauthPost.statusCode).toBe(HTTP.unauthorized);
    expect(unauthPost.json<Problem>().code).toBe("UNAUTHENTICATED");

    const unauthList = await call("GET", BACKTESTS_PATH);
    expect(unauthList.statusCode).toBe(HTTP.unauthorized);

    const unauthGet = await call("GET", `${BACKTESTS_PATH}/${DUMMY_UUID}`);
    expect(unauthGet.statusCode).toBe(HTTP.unauthorized);

    const unverified = await createUser("unverified", false);
    const forbiddenPost = await call("POST", BACKTESTS_PATH, {
      cookie: unverified.cookie,
      body: buildSpec({ kind: "symbol", symbol: SYMBOL.stockA }),
    });
    expect(forbiddenPost.statusCode).toBe(HTTP.forbidden);
    expect(forbiddenPost.json<Problem>().code).toBe("EMAIL_NOT_VERIFIED");

    const forbiddenList = await call("GET", BACKTESTS_PATH, { cookie: unverified.cookie });
    expect(forbiddenList.statusCode).toBe(HTTP.forbidden);
  });

  it("enforces 10 runs per VN day (429 BACKTEST_DAILY_LIMIT) and resets at next VN midnight", async () => {
    const user = await createUser("daily-limit", true);
    const body = buildSpec({ kind: "symbol", symbol: SYMBOL.stockA });

    for (let index = 0; index < BACKTEST_DAILY_RUNS; index += 1) {
      const response = await call("POST", BACKTESTS_PATH, { cookie: user.cookie, body });
      expect(response.statusCode).toBe(HTTP.accepted);
      const created = response.json<BacktestCreateResponse>();
      expect(created.status).toBe("queued");
      expect(created.resolvedSymbolsCount).toBe(1);
      expect(created.warnings).toEqual([]);
    }

    const eleventh = await call("POST", BACKTESTS_PATH, { cookie: user.cookie, body });
    expect(eleventh.statusCode).toBe(HTTP.tooManyRequests);
    expect(eleventh.json<Problem>().code).toBe("BACKTEST_DAILY_LIMIT");

    // Advance from 2030-05-06T16:59:59Z (23:59:59 +07) to 2030-05-06T17:00:01Z (00:00:01 +07 next day).
    clock.advance(ADVANCE_TO_NEXT_VN_DAY_MS);
    expect(clock.now().toISOString()).toBe(VN_DAY2_START_ISO);

    const nextDay = await call("POST", BACKTESTS_PATH, { cookie: user.cookie, body });
    expect(nextDay.statusCode).toBe(HTTP.accepted);
    expect(nextDay.json<BacktestCreateResponse>().status).toBe("queued");
  });
});

describe("Backtest API universe resolution", () => {
  it("uses screener_snapshot_history at spec.from without survivorship_bias, and warns on live fallback", async () => {
    const user = await createUser("screen-user", true);
    const screenId = await insertSavedScreen(user.id, "Low PE");

    // Seed history at FROM_DATE where stockB matches (PE=8 < 15), whereas live snapshot has stockA (PE=10 < 15).
    await insertHistorySnapshotRows(db, HISTORY_SNAPSHOT_ROWS);

    const withHistory = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "screen", screenId }, { from: FROM_DATE }),
    });
    expect(withHistory.statusCode).toBe(HTTP.accepted);
    const historyRun = withHistory.json<BacktestCreateResponse>();
    expect(historyRun.warnings).toEqual([]);

    const historyDetail = await call("GET", `${BACKTESTS_PATH}/${historyRun.id}`, {
      cookie: user.cookie,
    });
    expect(historyDetail.statusCode).toBe(HTTP.ok);
    expect(historyDetail.json<BacktestRunDetail>().resolvedSymbols).toEqual([SYMBOL.stockB]);
    expect(historyDetail.json<BacktestRunDetail>().warnings).toEqual([]);

    // Request a different from date that has no history snapshot -> falls back to live snapshot + survivorship_bias.
    const withoutHistory = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "screen", screenId }, { from: "2030-02-01" }),
    });
    expect(withoutHistory.statusCode).toBe(HTTP.accepted);
    const fallbackRun = withoutHistory.json<BacktestCreateResponse>();
    expect(fallbackRun.warnings).toContain("survivorship_bias");

    const fallbackDetail = await call("GET", `${BACKTESTS_PATH}/${fallbackRun.id}`, {
      cookie: user.cookie,
    });
    expect(fallbackDetail.statusCode).toBe(HTTP.ok);
    expect(fallbackDetail.json<BacktestRunDetail>().resolvedSymbols).toEqual([SYMBOL.stockA]);
    expect(fallbackDetail.json<BacktestRunDetail>().warnings).toContain("survivorship_bias");
  });

  it("returns 503 SCREENER_SNAPSHOT_MISSING when both history and live snapshot are missing", async () => {
    const user = await createUser("missing-snap", true);
    const screenId = await insertSavedScreen(user.id, "Missing Snap");
    await dropGoldSnapshotFixture(db);

    const response = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "screen", screenId }),
    });
    expect(response.statusCode).toBe(HTTP.serviceUnavailable);
    expect(response.json<Problem>().code).toBe("SCREENER_SNAPSHOT_MISSING");
  });
});

describe("Backtest API isolation", () => {
  it("returns 404 for another user's backtest run, watchlist, or saved screen", async () => {
    const owner = await createUser("owner", true);
    const other = await createUser("other", true);

    const watchlistId = await insertWatchlist(owner.id, "Owner List", [SYMBOL.stockA]);
    const screenId = await insertSavedScreen(owner.id, "Owner Screen");

    const created = await call("POST", BACKTESTS_PATH, {
      cookie: owner.cookie,
      body: buildSpec({ kind: "symbol", symbol: SYMBOL.stockA }),
    });
    expect(created.statusCode).toBe(HTTP.accepted);
    const runId = created.json<BacktestCreateResponse>().id;

    const otherGet = await call("GET", `${BACKTESTS_PATH}/${runId}`, { cookie: other.cookie });
    expect(otherGet.statusCode).toBe(HTTP.notFound);
    expect(otherGet.json<Problem>().code).toBe("NOT_FOUND");

    const otherWatchlist = await call("POST", BACKTESTS_PATH, {
      cookie: other.cookie,
      body: buildSpec({ kind: "watchlist", watchlistId }),
    });
    expect(otherWatchlist.statusCode).toBe(HTTP.notFound);
    expect(otherWatchlist.json<Problem>().code).toBe("NOT_FOUND");

    const otherScreen = await call("POST", BACKTESTS_PATH, {
      cookie: other.cookie,
      body: buildSpec({ kind: "screen", screenId }),
    });
    expect(otherScreen.statusCode).toBe(HTTP.notFound);
    expect(otherScreen.json<Problem>().code).toBe("NOT_FOUND");
  });
});

describe("Backtest API BR-107 (no derivatives)", () => {
  it("rejects derivatives and unknown symbols with 400 BACKTEST_EMPTY_UNIVERSE (BR-107)", async () => {
    const user = await createUser("br107", true);

    for (const badSymbol of [SYMBOL.futures, SYMBOL.cw, SYMBOL.unknown]) {
      const response = await call("POST", BACKTESTS_PATH, {
        cookie: user.cookie,
        body: buildSpec({ kind: "symbol", symbol: badSymbol }),
      });
      expect(response.statusCode).toBe(HTTP.badRequest);
      expect(response.json<Problem>().code).toBe("BACKTEST_EMPTY_UNIVERSE");
    }

    const derivativesOnlyList = await insertWatchlist(user.id, "Derivatives Only", [
      SYMBOL.futures,
      SYMBOL.cw,
    ]);
    const emptyListResponse = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "watchlist", watchlistId: derivativesOnlyList }),
    });
    expect(emptyListResponse.statusCode).toBe(HTTP.badRequest);
    expect(emptyListResponse.json<Problem>().code).toBe("BACKTEST_EMPTY_UNIVERSE");

    // Mixed watchlist keeps only stock/etf instruments.
    const mixedList = await insertWatchlist(user.id, "Mixed", [
      SYMBOL.stockA,
      SYMBOL.etf,
      SYMBOL.futures,
      SYMBOL.cw,
    ]);
    const mixedResponse = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "watchlist", watchlistId: mixedList }),
    });
    expect(mixedResponse.statusCode).toBe(HTTP.accepted);
    const detail = await call("GET", `${BACKTESTS_PATH}/${mixedResponse.json<BacktestCreateResponse>().id}`, {
      cookie: user.cookie,
    });
    expect(detail.json<BacktestRunDetail>().resolvedSymbols).toEqual([SYMBOL.stockA, SYMBOL.etf]);
  });
});

describe("Backtest API universe truncation", () => {
  it("truncates universes > 100 symbols by market_cap DESC and adds universe_truncated warning", async () => {
    const user = await createUser("truncate", true);
    const bulkSymbols: string[] = [];
    const instrumentRows = [];
    const snapshotRows: SnapshotRowInput[] = [];

    for (let index = 1; index <= BULK_STOCK_COUNT; index += 1) {
      const sym = `${SYMBOL_PREFIX}M${String(index).padStart(PAD_WIDTH, "0")}`;
      bulkSymbols.push(sym);
      instrumentRows.push({
        symbol: sym,
        exchange: "HOSE",
        kind: "stock",
        price_scale: PRICE_SCALE_STOCK,
        status: "listed",
      });
      snapshotRows.push({
        as_of: LIVE_SNAPSHOT_DATE,
        symbol: sym,
        exchange: "HOSE",
        kind: "stock",
        price_date: LIVE_SNAPSHOT_DATE,
        price: 10_000,
        market_cap: index * CAP_BASE, // higher index => larger market cap
      });
    }

    await db.insertInto("instruments").values(instrumentRows).execute();
    await insertSnapshotRows(db, snapshotRows);
    const bigWatchlist = await insertWatchlist(user.id, "Big List", bulkSymbols);

    const response = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "watchlist", watchlistId: bigWatchlist }),
    });
    expect(response.statusCode).toBe(HTTP.accepted);
    const created = response.json<BacktestCreateResponse>();
    expect(created.resolvedSymbolsCount).toBe(BACKTEST_MAX_SYMBOLS);
    expect(created.warnings).toContain("universe_truncated");

    const detail = await call("GET", `${BACKTESTS_PATH}/${created.id}`, { cookie: user.cookie });
    const resolved = detail.json<BacktestRunDetail>().resolvedSymbols;
    expect(resolved).toHaveLength(BACKTEST_MAX_SYMBOLS);
    // Highest market_cap is M105, lowest kept is M006; M001..M005 are dropped.
    expect(resolved[0]).toBe(`${SYMBOL_PREFIX}M105`);
    expect(resolved[BACKTEST_MAX_SYMBOLS - 1]).toBe(`${SYMBOL_PREFIX}M006`);
    expect(resolved).not.toContain(`${SYMBOL_PREFIX}M005`);
  });
});

describe("Backtest API invalid saved screen", () => {
  it("returns 422 SCREEN_QUERY_INVALID when a saved screen query no longer parses (Ruling 3)", async () => {
    const user = await createUser("invalid-screen", true);
    const inserted = await db
      .insertInto("saved_screens")
      .values({
        user_id: user.id,
        name: "Corrupt Screen",
        query: JSON.stringify({ conditions: [{ field: "removed_metric", op: "gt", value: 1 }] }),
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const response = await call("POST", BACKTESTS_PATH, {
      cookie: user.cookie,
      body: buildSpec({ kind: "screen", screenId: inserted.id }),
    });
    expect(response.statusCode).toBe(HTTP.unprocessableEntity);
    expect(response.json<Problem>().code).toBe("SCREEN_QUERY_INVALID");
  });
});

describe("Backtest API list and detail", () => {
  it("returns disclaimer and result on GET /backtests/:id and caps GET /backtests at 20 most recent", async () => {
    const user = await createUser("list-and-detail", true);
    const totalToInsert = BACKTEST_KEEP_RESULTS + EXTRA_RUNS_OVER_KEEP;
    const insertedIds = await seedBacktestRuns(user.id, totalToInsert);

    const latestId = insertedIds[insertedIds.length - 1]!;
    const oldestId = insertedIds[0]!;
    await db
      .insertInto("backtest_results")
      .values({
        run_id: latestId,
        equity: JSON.stringify(SAMPLE_RESULT.equity),
        trades: JSON.stringify(SAMPLE_RESULT.trades),
        metrics: JSON.stringify(SAMPLE_RESULT.metrics),
      })
      .execute();

    const listResponse = await call("GET", BACKTESTS_PATH, { cookie: user.cookie });
    expect(listResponse.statusCode).toBe(HTTP.ok);
    const { items } = listResponse.json<BacktestRunList>();
    expect(items).toHaveLength(BACKTEST_KEEP_RESULTS);
    expect(items[0]?.id).toBe(latestId);
    expect(items[0]?.metrics).toEqual(SAMPLE_METRICS);
    expect(items[1]?.metrics).toBeNull();
    expect(items.map((item) => item.id)).not.toContain(oldestId);

    const detailDone = await call("GET", `${BACKTESTS_PATH}/${latestId}`, { cookie: user.cookie });
    expect(detailDone.statusCode).toBe(HTTP.ok);
    const doneBody = detailDone.json<BacktestRunDetail>();
    expect(doneBody.disclaimer).toBe(BACKTEST_DISCLAIMER);
    expect(doneBody.status).toBe("done");
    expect(doneBody.result).toEqual(SAMPLE_RESULT);

    const secondLatestId = insertedIds[insertedIds.length - SECOND_TO_LAST_OFFSET]!;
    const detailQueued = await call("GET", `${BACKTESTS_PATH}/${secondLatestId}`, {
      cookie: user.cookie,
    });
    expect(detailQueued.statusCode).toBe(HTTP.ok);
    const queuedBody = detailQueued.json<BacktestRunDetail>();
    expect(queuedBody.disclaimer).toBe(BACKTEST_DISCLAIMER);
    expect(queuedBody.result).toBeNull();
  });
});

describe("Backtest international market guard", () => {
  it("rejects backtesting a US stock with 422 INSTRUMENT_MARKET_UNSUPPORTED", async () => {
    const user = await createUser("us-backtest", true);
    await db
      .insertInto("instruments")
      .values({ symbol: "S15BKT.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    try {
      const response = await call("POST", BACKTESTS_PATH, {
        cookie: user.cookie,
        body: buildSpec({ kind: "symbol", symbol: "S15BKT.US" }),
      });
      expect(response.statusCode).toBe(HTTP.unprocessableEntity);
      expect(response.json<Problem>().code).toBe("INSTRUMENT_MARKET_UNSUPPORTED");
    } finally {
      await db.deleteFrom("instruments").where("symbol", "=", "S15BKT.US").execute();
    }
  });
});
