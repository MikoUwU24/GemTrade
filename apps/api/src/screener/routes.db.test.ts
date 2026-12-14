import {
  SCREEN_MAX_CONDITIONS,
  type ScreenerFieldInfo,
  type ScreenerPreset,
  type ScreenResult,
  type ScreenRow,
} from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { FastifyInstance, InjectOptions } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeClock, FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { hashToken } from "../auth/tokens.js";
import {
  createGoldSnapshotFixture,
  dropGoldSnapshotFixture,
  insertSnapshotRows,
  type SnapshotRowInput,
} from "./test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;

const APP_ORIGIN = "http://app.test";
const EMAIL_DOMAIN = "@screener-test.example";
const RUN_PATH = "/screener/run";
const EXPORT_PATH = "/screener/export.csv";
const BASE_TIME_ISO = "2030-04-02T03:00:00.000Z";
const SNAPSHOT_DATE = "2030-04-01";
const LIVE_TS_ISO = "2030-04-02T03:00:00.000Z"; // 10:00 Asia/Ho_Chi_Minh on 2030-04-02 (> SNAPSHOT_DATE)
const STALE_TS_ISO = "2030-04-01T08:00:00.000Z"; // 15:00 Asia/Ho_Chi_Minh on 2030-04-01 (= SNAPSHOT_DATE)

const SYMBOL_PREFIX = "SCR";
const SYMBOL = {
  demoMatchLive: `${SYMBOL_PREFIX}VAL`,
  demoMatchStale: `${SYMBOL_PREFIX}STL`,
  highPe: `${SYMBOL_PREFIX}HPE`,
  lowRoe: `${SYMBOL_PREFIX}LRE`,
  belowSma200: `${SYMBOL_PREFIX}BSMA`,
  negativeEps: `${SYMBOL_PREFIX}NEG`,
  zeroEps: `${SYMBOL_PREFIX}ZRO`,
} as const;

const PRICE_SCALE_STOCK = 2;
const DEMO_LIVE_EOD_PRICE = 100_000;
const DEMO_LIVE_CLOSE_SCALED = 11_000_000;
const DEMO_LIVE_PRICE = 110_000;
const DEMO_STALE_EOD_PRICE = 50_000;
const DEMO_STALE_CLOSE_SCALED = 7_500_000;

const DEMO_PE_LIMIT = 12;
const DEMO_ROE_MIN = 0.15;
const DEMO_SMA200_MIN = 0;
const EXPECTED_DEMO_MATCH_COUNT = 2;
const TOO_MANY_CONDITIONS = SCREEN_MAX_CONDITIONS + 1;
const EXPECTED_PRESET_COUNT = 3;
const EXPECTED_MISSING_DETAIL =
  "Screener snapshot not built yet; run the build-screener job (dbt) after EOD.";

const HTTP = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  serviceUnavailable: 503,
} as const;

const SEED_INSTRUMENTS = [
  { symbol: SYMBOL.demoMatchLive, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.demoMatchStale, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.highPe, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.lowRoe, exchange: "HNX", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.belowSma200, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.negativeEps, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.zeroEps, exchange: "UPCOM", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
] as const;

const SEED_LATEST_PRICES = [
  { symbol: SYMBOL.demoMatchLive, ts: new Date(LIVE_TS_ISO), close: DEMO_LIVE_CLOSE_SCALED },
  { symbol: SYMBOL.demoMatchStale, ts: new Date(STALE_TS_ISO), close: DEMO_STALE_CLOSE_SCALED },
] as const;

const SEED_SNAPSHOT_ROWS: readonly SnapshotRowInput[] = [
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.demoMatchLive,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Technology",
    price_date: SNAPSHOT_DATE,
    price: DEMO_LIVE_EOD_PRICE,
    issue_shares: 1_000_000,
    eps_ttm: 10_000, // live PE = 110_000 / 10_000 = 11 (< 12)
    equity: 100_000_000_000,
    roe: 0.22,
    sma200: 95_000, // live price_vs_sma200 > 0
    avg_traded_value_20d: 10_000_000_000,
    revenue_growth_yoy: 0.2,
    profit_growth_yoy: 0.25,
    rsi14: 60,
    close_21d_ago: 95_000,
    vol_ratio_20d: 1.8,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.demoMatchStale,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Retail",
    price_date: SNAPSHOT_DATE,
    price: DEMO_STALE_EOD_PRICE,
    issue_shares: 2_000_000,
    eps_ttm: 5_000, // EOD PE = 50_000 / 5_000 = 10 (< 12); stale live 75_000 would be PE 15 (>= 12)
    equity: 100_000_000_000,
    roe: 0.18,
    sma200: 45_000, // EOD price_vs_sma200 > 0
    avg_traded_value_20d: 8_000_000_000,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.highPe,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Banking",
    price_date: SNAPSHOT_DATE,
    price: 150_000,
    issue_shares: 1_000_000,
    eps_ttm: 10_000, // PE = 15 (>= 12)
    roe: 0.25,
    sma200: 120_000,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.lowRoe,
    exchange: "HNX",
    kind: "stock",
    company_type: "normal",
    industry: "Materials",
    price_date: SNAPSHOT_DATE,
    price: 40_000,
    issue_shares: 1_000_000,
    eps_ttm: 5_000, // PE = 8
    roe: 0.1, // <= 0.15
    sma200: 35_000,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.belowSma200,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Industrial",
    price_date: SNAPSHOT_DATE,
    price: 40_000,
    issue_shares: 1_000_000,
    eps_ttm: 5_000, // PE = 8
    roe: 0.2,
    sma200: 50_000, // price_vs_sma200 < 0
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.negativeEps,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Materials",
    price_date: SNAPSHOT_DATE,
    price: 20_000,
    issue_shares: 1_000_000,
    eps_ttm: -2_000, // EPS < 0 => pe is null
    roe: 0.2,
    sma200: 15_000,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.zeroEps,
    exchange: "UPCOM",
    kind: "stock",
    company_type: "normal",
    industry: "Industrial",
    price_date: SNAPSHOT_DATE,
    price: 10_000,
    issue_shares: 1_000_000,
    eps_ttm: 0, // EPS == 0 => pe is null
    roe: 0.2,
    sma200: 8_000,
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

async function createUserCookie(name: string, emailVerified: boolean): Promise<string> {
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
  const token = `${name}-screener-session-token`;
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
  return `gt_session=${token}`;
}

async function cleanUpScrRecords(): Promise<void> {
  await db.deleteFrom("users").where("email", "like", `%${EMAIL_DOMAIN}`).execute();
  await db.deleteFrom("latest_prices").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
  await db.deleteFrom("instruments").where("symbol", "like", `${SYMBOL_PREFIX}%`).execute();
}

async function seedFixture(): Promise<void> {
  await cleanUpScrRecords();
  await createGoldSnapshotFixture(db);
  await db.insertInto("instruments").values([...SEED_INSTRUMENTS]).execute();
  await db.insertInto("latest_prices").values([...SEED_LATEST_PRICES]).execute();
  await insertSnapshotRows(db, SEED_SNAPSHOT_ROWS);
}

function findRow(rows: readonly ScreenRow[], symbol: string): ScreenRow {
  const match = rows.find((row) => row.symbol === symbol);
  if (match === undefined) {
    throw new Error(`Expected symbol ${symbol} in screen result`);
  }
  return match;
}

beforeAll(async () => {
  if (redis.options.db !== TEST_VALKEY_DB) {
    throw new Error(`TEST_VALKEY_URL must select db ${TEST_VALKEY_DB}; refusing to flush another db`);
  }
});

beforeEach(async () => {
  await seedFixture();
  await redis.flushdb();
  clock = new FakeClock(new Date(BASE_TIME_ISO));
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
    await cleanUpScrRecords();
  } finally {
    await redis.quit();
    await closeDb(db);
  }
});

describe("POST /screener/run — queries", () => {
  it("runs without a session cookie (public endpoint)", async () => {
    const response = await call("POST", RUN_PATH, {
      body: {
        conditions: [],
        sort: { field: "symbol", direction: "asc" },
        columns: ["price"],
      },
    });

    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<ScreenResult>();
    expect(body.asOf).toBe(SNAPSHOT_DATE);
    expect(body.total).toBe(SEED_SNAPSHOT_ROWS.length);
    expect(body.rows).toHaveLength(SEED_SNAPSHOT_ROWS.length);
  });

  it("demo query from S9 (pe < 12, roe > 0.15, price_vs_sma200 > 0) returns exact expected symbols", async () => {
    const response = await call("POST", RUN_PATH, {
      body: {
        conditions: [
          { field: "pe", op: "lt", value: DEMO_PE_LIMIT },
          { field: "roe", op: "gt", value: DEMO_ROE_MIN },
          { field: "price_vs_sma200", op: "gt", value: DEMO_SMA200_MIN },
        ],
        sort: { field: "symbol", direction: "asc" },
        columns: ["pe", "roe", "price_vs_sma200"],
      },
    });

    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<ScreenResult>();
    expect(body.rows.map((row) => row.symbol)).toEqual([
      SYMBOL.demoMatchStale,
      SYMBOL.demoMatchLive,
    ]);
    expect(body.total).toBe(EXPECTED_DEMO_MATCH_COUNT);
  });
});

describe("POST /screener/run — pricing and business rules", () => {
  it("pe lt 12 excludes stocks with EPS <= 0 (pe null)", async () => {
    const unfiltered = await call("POST", RUN_PATH, {
      body: {
        conditions: [],
        sort: { field: "symbol", direction: "asc" },
        columns: ["pe"],
      },
    });
    expect(unfiltered.statusCode).toBe(HTTP.ok);
    const allRows = unfiltered.json<ScreenResult>().rows;
    expect(findRow(allRows, SYMBOL.negativeEps).values.pe).toBeNull();
    expect(findRow(allRows, SYMBOL.zeroEps).values.pe).toBeNull();

    const filtered = await call("POST", RUN_PATH, {
      body: {
        conditions: [{ field: "pe", op: "lt", value: DEMO_PE_LIMIT }],
        sort: { field: "symbol", direction: "asc" },
        columns: ["pe"],
      },
    });
    expect(filtered.statusCode).toBe(HTTP.ok);
    const symbols = filtered.json<ScreenResult>().rows.map((row) => row.symbol);
    expect(symbols).not.toContain(SYMBOL.negativeEps);
    expect(symbols).not.toContain(SYMBOL.zeroEps);
    expect(symbols).toContain(SYMBOL.demoMatchLive);
    expect(symbols).toContain(SYMBOL.demoMatchStale);
  });

  it("stale latest price falls back to EOD while newer latest price uses live", async () => {
    const response = await call("POST", RUN_PATH, {
      body: {
        conditions: [],
        sort: { field: "symbol", direction: "asc" },
        columns: ["price"],
      },
    });

    expect(response.statusCode).toBe(HTTP.ok);
    const rows = response.json<ScreenResult>().rows;

    const staleRow = findRow(rows, SYMBOL.demoMatchStale);
    expect(staleRow.priceSource).toBe("eod");
    expect(staleRow.values.price).toBe(DEMO_STALE_EOD_PRICE);

    const liveRow = findRow(rows, SYMBOL.demoMatchLive);
    expect(liveRow.priceSource).toBe("live");
    expect(liveRow.values.price).toBe(DEMO_LIVE_PRICE);
  });
});

describe("POST /screener/run — validation and errors", () => {
  it("rejects 11 conditions with 400 VALIDATION_FAILED", async () => {
    const conditions = Array.from({ length: TOO_MANY_CONDITIONS }, () => ({
      field: "pe",
      op: "lt",
      value: DEMO_PE_LIMIT,
    }));

    const response = await call("POST", RUN_PATH, { body: { conditions } });
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("rejects an unknown field with 400 VALIDATION_FAILED", async () => {
    const response = await call("POST", RUN_PATH, {
      body: {
        conditions: [{ field: "not_a_real_field", op: "gt", value: 1 }],
      },
    });
    expect(response.statusCode).toBe(HTTP.badRequest);
    expect(response.json()).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("returns 503 SCREENER_SNAPSHOT_MISSING when snapshot table is missing or empty", async () => {
    await sql`DELETE FROM gold.screener_snapshot`.execute(db);
    const emptyResponse = await call("POST", RUN_PATH, { body: { conditions: [] } });
    expect(emptyResponse.statusCode).toBe(HTTP.serviceUnavailable);
    expect(emptyResponse.json()).toMatchObject({
      status: HTTP.serviceUnavailable,
      code: "SCREENER_SNAPSHOT_MISSING",
      detail: EXPECTED_MISSING_DETAIL,
    });

    await dropGoldSnapshotFixture(db);
    const missingResponse = await call("POST", RUN_PATH, { body: { conditions: [] } });
    expect(missingResponse.statusCode).toBe(HTTP.serviceUnavailable);
    expect(missingResponse.json()).toMatchObject({
      status: HTTP.serviceUnavailable,
      code: "SCREENER_SNAPSHOT_MISSING",
      detail: EXPECTED_MISSING_DETAIL,
    });
  });
});

describe("GET /screener/fields", () => {
  it("lists gross_margin with appliesTo ['normal']", async () => {
    const response = await call("GET", "/screener/fields");

    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<{ fields: ScreenerFieldInfo[] }>();
    const grossMargin = body.fields.find((field) => field.id === "gross_margin");
    expect(grossMargin).toBeDefined();
    expect(grossMargin?.appliesTo).toEqual(["normal"]);
  });
});

describe("GET /screener/presets", () => {
  it("returns three presets and each preset query runs with 200", async () => {
    const response = await call("GET", "/screener/presets");

    expect(response.statusCode).toBe(HTTP.ok);
    const body = response.json<{ presets: ScreenerPreset[] }>();
    expect(body.presets).toHaveLength(EXPECTED_PRESET_COUNT);

    for (const preset of body.presets) {
      const runResponse = await call("POST", RUN_PATH, { body: preset.query });
      expect(runResponse.statusCode).toBe(HTTP.ok);
      const result = runResponse.json<ScreenResult>();
      expect(result.asOf).toBe(SNAPSHOT_DATE);
    }
  });
});

describe("POST /screener/export.csv — auth", () => {
  it("export requires login -> 401", async () => {
    const response = await call("POST", EXPORT_PATH, {
      body: { conditions: [] },
    });

    expect(response.statusCode).toBe(HTTP.unauthorized);
    expect(response.json()).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("unverified -> 403 EMAIL_NOT_VERIFIED", async () => {
    const unverifiedCookie = await createUserCookie("unverified-exporter", false);

    const response = await call("POST", EXPORT_PATH, {
      cookie: unverifiedCookie,
      body: { conditions: [] },
    });

    expect(response.statusCode).toBe(HTTP.forbidden);
    expect(response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });
});

describe("POST /screener/export.csv — output", () => {
  it("verified user gets all matching rows ignoring limit", async () => {
    const verifiedCookie = await createUserCookie("verified-exporter", true);

    const response = await call("POST", EXPORT_PATH, {
      cookie: verifiedCookie,
      body: {
        conditions: [],
        sort: { field: "symbol", direction: "asc" },
        columns: ["pe", "roe"],
        limit: 1,
      },
    });

    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.body.startsWith("\uFEFF")).toBe(true);

    const lines = response.body.slice(1).split("\r\n");
    expect(lines[lines.length - 1]).toBe("");
    const nonEmptyLines = lines.slice(0, -1);
    expect(nonEmptyLines[0]).toBe("symbol,exchange,kind,company_type,industry,price_source,pe,roe");
    expect(nonEmptyLines).toHaveLength(SEED_SNAPSHOT_ROWS.length + 1);
  });

  it("content-disposition carries asOf", async () => {
    const verifiedCookie = await createUserCookie("disposition-exporter", true);

    const response = await call("POST", EXPORT_PATH, {
      cookie: verifiedCookie,
      body: { conditions: [] },
    });

    expect(response.statusCode).toBe(HTTP.ok);
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename="screener-${SNAPSHOT_DATE}.csv"`,
    );
  });
});

describe("POST /screener/export.csv — errors", () => {
  it("returns 503 SCREENER_SNAPSHOT_MISSING when snapshot is missing or empty", async () => {
    const verifiedCookie = await createUserCookie("missing-snapshot-exporter", true);

    await sql`DELETE FROM gold.screener_snapshot`.execute(db);
    const emptyResponse = await call("POST", EXPORT_PATH, {
      cookie: verifiedCookie,
      body: { conditions: [] },
    });
    expect(emptyResponse.statusCode).toBe(HTTP.serviceUnavailable);
    expect(emptyResponse.json()).toMatchObject({
      status: HTTP.serviceUnavailable,
      code: "SCREENER_SNAPSHOT_MISSING",
      detail: EXPECTED_MISSING_DETAIL,
    });

    await dropGoldSnapshotFixture(db);
    const missingResponse = await call("POST", EXPORT_PATH, {
      cookie: verifiedCookie,
      body: { conditions: [] },
    });
    expect(missingResponse.statusCode).toBe(HTTP.serviceUnavailable);
    expect(missingResponse.json()).toMatchObject({
      status: HTTP.serviceUnavailable,
      code: "SCREENER_SNAPSHOT_MISSING",
      detail: EXPECTED_MISSING_DETAIL,
    });
  });
});

describe("Screener international symbol isolation", () => {
  it("POST /screener/run excludes non-VN instruments such as a US stock", async () => {
    await db
      .insertInto("instruments")
      .values({ symbol: "S15SCRN.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    await insertSnapshotRows(db, [
      {
        as_of: SNAPSHOT_DATE,
        symbol: "S15SCRN.US",
        exchange: "NASDAQ",
        kind: "stock",
        company_type: "normal",
        industry: "Technology",
        price_date: SNAPSHOT_DATE,
        price: 20_000,
        issue_shares: 1_000_000,
        eps_ttm: 2_000,
        roe: 0.25,
        sma200: 15_000,
      },
    ]);
    try {
      const response = await call("POST", RUN_PATH, { body: { conditions: [] } });
      expect(response.statusCode).toBe(HTTP.ok);
      expect(response.json<ScreenResult>().rows.map((row) => row.symbol)).not.toContain("S15SCRN.US");
    } finally {
      await sql`DELETE FROM gold.screener_snapshot WHERE symbol = 'S15SCRN.US'`.execute(db);
      await db.deleteFrom("instruments").where("symbol", "=", "S15SCRN.US").execute();
    }
  });
});
