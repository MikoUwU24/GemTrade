import { screenQuerySchema, type ScreenRow } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { sql } from "kysely";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  getSnapshotAsOf,
  listHistoryDates,
  runScreen,
  runScreenOnHistory,
  SnapshotMissingError,
  streamScreen,
} from "./queries.js";
import {
  createGoldSnapshotFixture,
  dropGoldSnapshotFixture,
  insertHistorySnapshotRows,
  insertSnapshotRows,
  type SnapshotRowInput,
} from "./test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";

const SYMBOL_PREFIX = "SCR";
const SNAPSHOT_DATE = "2030-04-01";
const LIVE_TS_ISO = "2030-04-02T03:00:00.000Z"; // 10:00 Asia/Ho_Chi_Minh on 2030-04-02 (> SNAPSHOT_DATE)
const STALE_TS_ISO = "2030-04-01T08:00:00.000Z"; // 15:00 Asia/Ho_Chi_Minh on 2030-04-01 (= SNAPSHOT_DATE)

const SYMBOL = {
  normalLive: `${SYMBOL_PREFIX}A`,
  normalStale: `${SYMBOL_PREFIX}B`,
  bank: `${SYMBOL_PREFIX}BK`,
  negativeEps: `${SYMBOL_PREFIX}NEG`,
  suspended: `${SYMBOL_PREFIX}SUS`,
  etf: `${SYMBOL_PREFIX}ETF`,
  cw: `${SYMBOL_PREFIX}CW`,
  future: `${SYMBOL_PREFIX}FUT`,
} as const;

const PRICE_SCALE_STOCK = 2;
const PRICE_SCALE_FUTURE = 1;
const SCRA_EOD_PRICE = 100_000;
const SCRA_LIVE_CLOSE_SCALED = 12_000_000;
const SCRA_LIVE_PRICE = 120_000;
const SCRA_SHARES = 1_000_000;
const SCRA_EPS = 10_000;
const SCRA_GROSS_MARGIN = 0.45;
const SCRA_DIVIDEND = 5_000;
const SCRA_CLOSE_21D_AGO = 80_000;
const SCRA_LIVE_MARKET_CAP = SCRA_LIVE_PRICE * SCRA_SHARES;
const SCRA_LIVE_PE = SCRA_LIVE_PRICE / SCRA_EPS;
const SCRA_LIVE_DIVIDEND_YIELD = SCRA_DIVIDEND / SCRA_LIVE_PRICE;
const SCRA_LIVE_CHANGE_1M = (SCRA_LIVE_PRICE - SCRA_CLOSE_21D_AGO) / SCRA_CLOSE_21D_AGO;

const SCRB_EOD_PRICE = 50_000;
const SCRB_STALE_CLOSE_SCALED = 6_000_000;
const SCRB_SHARES = 2_000_000;
const SCRB_EPS = 5_000;
const SCRB_EOD_MARKET_CAP = SCRB_EOD_PRICE * SCRB_SHARES;
const SCRB_EOD_PE = SCRB_EOD_PRICE / SCRB_EPS;

const SCRBK_PRICE = 30_000;
const SCRBK_SHARES = 3_000_000;
const SCRBK_EPS = 3_000;
const SCRBK_RAW_GROSS_MARGIN = 0.65;

const TOTAL_ELIGIBLE = 6;
const PE_FILTER_LIMIT = 12;
const GROSS_MARGIN_FILTER_MIN = 0.2;
const PAGE_LIMIT = 2;
const OFFSET_SECOND_PAGE = 2;
const OFFSET_THIRD_PAGE = 4;
const STREAM_IGNORED_LIMIT = 1;
const STREAM_IGNORED_OFFSET = 3;
const FLOAT_PRECISION = 6;

const SEED_INSTRUMENTS = [
  { symbol: SYMBOL.normalLive, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.normalStale, exchange: "HNX", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.bank, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.negativeEps, exchange: "HOSE", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.suspended, exchange: "UPCOM", kind: "stock", price_scale: PRICE_SCALE_STOCK, status: "suspended" },
  { symbol: SYMBOL.etf, exchange: "HOSE", kind: "etf", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.cw, exchange: "HOSE", kind: "cw", price_scale: PRICE_SCALE_STOCK, status: "listed" },
  { symbol: SYMBOL.future, exchange: "HNX", kind: "future", price_scale: PRICE_SCALE_FUTURE, status: "listed" },
] as const;

const SEED_LATEST_PRICES = [
  { symbol: SYMBOL.normalLive, ts: new Date(LIVE_TS_ISO), close: SCRA_LIVE_CLOSE_SCALED },
  { symbol: SYMBOL.normalStale, ts: new Date(STALE_TS_ISO), close: SCRB_STALE_CLOSE_SCALED },
] as const;

const SEED_SNAPSHOT_ROWS: readonly SnapshotRowInput[] = [
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.normalLive,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Technology",
    price_date: SNAPSHOT_DATE,
    price: SCRA_EOD_PRICE,
    issue_shares: SCRA_SHARES,
    eps_ttm: SCRA_EPS,
    gross_margin: SCRA_GROSS_MARGIN,
    dividend_ttm_per_share: SCRA_DIVIDEND,
    close_21d_ago: SCRA_CLOSE_21D_AGO,
    roe: 0.2,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.normalStale,
    exchange: "HNX",
    kind: "stock",
    company_type: "normal",
    industry: "Retail",
    price_date: SNAPSHOT_DATE,
    price: SCRB_EOD_PRICE,
    issue_shares: SCRB_SHARES,
    eps_ttm: SCRB_EPS,
    gross_margin: 0.3,
    dividend_ttm_per_share: 2_000,
    close_21d_ago: 40_000,
    roe: 0.15,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.bank,
    exchange: "HOSE",
    kind: "stock",
    company_type: "bank",
    industry: "Banking",
    price_date: SNAPSHOT_DATE,
    price: SCRBK_PRICE,
    issue_shares: SCRBK_SHARES,
    eps_ttm: SCRBK_EPS,
    gross_margin: SCRBK_RAW_GROSS_MARGIN,
    roe: 0.18,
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
    eps_ttm: -2_000,
    gross_margin: 0.1,
    roe: -0.05,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.suspended,
    exchange: "UPCOM",
    kind: "stock",
    company_type: "normal",
    industry: "Industrial",
    price_date: SNAPSHOT_DATE,
    price: 10_000,
    issue_shares: 500_000,
    eps_ttm: 0,
    gross_margin: null,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.etf,
    exchange: "HOSE",
    kind: "etf",
    company_type: null,
    industry: null,
    price_date: SNAPSHOT_DATE,
    price: 25_000,
    issue_shares: 1_000_000,
    eps_ttm: null,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.cw,
    exchange: "HOSE",
    kind: "cw",
    price_date: SNAPSHOT_DATE,
    price: 2_000,
  },
  {
    as_of: SNAPSHOT_DATE,
    symbol: SYMBOL.future,
    exchange: "HNX",
    kind: "future",
    price_date: SNAPSHOT_DATE,
    price: 1_300,
  },
];

const db = createDb(TEST_DATABASE_URL);

async function cleanUpScrRecords(): Promise<void> {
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

async function collectStream(iterable: AsyncIterable<ScreenRow>): Promise<ScreenRow[]> {
  const rows: ScreenRow[] = [];
  for await (const row of iterable) {
    rows.push(row);
  }
  return rows;
}

beforeEach(async () => {
  await seedFixture();
});

afterAll(async () => {
  try {
    await dropGoldSnapshotFixture(db);
    await cleanUpScrRecords();
  } finally {
    await closeDb(db);
  }
});

describe("universe", () => {
  it("excludes cw and future", async () => {
    const query = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["price"],
    });

    const result = await runScreen(db, query);
    const symbols = result.rows.map((row) => row.symbol);

    expect(result.asOf).toBe(SNAPSHOT_DATE);
    expect(result.total).toBe(TOTAL_ELIGIBLE);
    expect(symbols).toEqual([
      SYMBOL.normalLive,
      SYMBOL.normalStale,
      SYMBOL.bank,
      SYMBOL.etf,
      SYMBOL.negativeEps,
      SYMBOL.suspended,
    ]);
    expect(symbols).not.toContain(SYMBOL.cw);
    expect(symbols).not.toContain(SYMBOL.future);
  });
});

describe("live pricing", () => {

  it("live price overrides eod when newer", async () => {
    const query = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["price", "market_cap", "pe"],
    });

    const result = await runScreen(db, query);
    const liveRow = findRow(result.rows, SYMBOL.normalLive);

    expect(liveRow.priceSource).toBe("live");
    expect(typeof liveRow.values.price).toBe("number");
    expect(liveRow.values.price).toBe(SCRA_LIVE_PRICE);
    expect(liveRow.values.market_cap).toBe(SCRA_LIVE_MARKET_CAP);
    expect(liveRow.values.pe).toBe(SCRA_LIVE_PE);
  });

  it("stale latest price is ignored", async () => {
    const query = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["price", "market_cap", "pe"],
    });

    const result = await runScreen(db, query);
    const staleRow = findRow(result.rows, SYMBOL.normalStale);

    expect(staleRow.priceSource).toBe("eod");
    expect(staleRow.values.price).toBe(SCRB_EOD_PRICE);
    expect(staleRow.values.market_cap).toBe(SCRB_EOD_MARKET_CAP);
    expect(staleRow.values.pe).toBe(SCRB_EOD_PE);
  });

  it("dividend_yield and change_1m use live price", async () => {
    const query = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["dividend_yield", "change_1m"],
    });

    const result = await runScreen(db, query);
    const liveRow = findRow(result.rows, SYMBOL.normalLive);

    expect(liveRow.values.dividend_yield).toBeCloseTo(SCRA_LIVE_DIVIDEND_YIELD, FLOAT_PRECISION);
    expect(liveRow.values.change_1m).toBeCloseTo(SCRA_LIVE_CHANGE_1M, FLOAT_PRECISION);
  });
});

describe("business rules", () => {
  it("pe null when eps <= 0 and excluded by pe lt 12", async () => {
    const allQuery = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["pe"],
    });
    const allResult = await runScreen(db, allQuery);

    expect(findRow(allResult.rows, SYMBOL.negativeEps).values.pe).toBeNull();
    expect(findRow(allResult.rows, SYMBOL.suspended).values.pe).toBeNull();

    const filteredQuery = screenQuerySchema.parse({
      conditions: [{ field: "pe", op: "lt", value: PE_FILTER_LIMIT }],
      sort: { field: "symbol", direction: "asc" },
      columns: ["pe"],
    });
    const filteredResult = await runScreen(db, filteredQuery);
    const symbols = filteredResult.rows.map((row) => row.symbol);

    expect(symbols).toEqual([SYMBOL.normalStale, SYMBOL.bank]);
    expect(symbols).not.toContain(SYMBOL.negativeEps);
    expect(symbols).not.toContain(SYMBOL.suspended);
  });

  it("gross_margin null for bank", async () => {
    const allQuery = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["gross_margin"],
    });
    const allResult = await runScreen(db, allQuery);
    expect(findRow(allResult.rows, SYMBOL.bank).values.gross_margin).toBeNull();
    expect(findRow(allResult.rows, SYMBOL.normalLive).values.gross_margin).toBe(SCRA_GROSS_MARGIN);

    const filteredQuery = screenQuerySchema.parse({
      conditions: [{ field: "gross_margin", op: "gt", value: GROSS_MARGIN_FILTER_MIN }],
      sort: { field: "symbol", direction: "asc" },
      columns: ["gross_margin"],
    });
    const filteredResult = await runScreen(db, filteredQuery);
    expect(filteredResult.rows.map((row) => row.symbol)).toEqual([
      SYMBOL.normalLive,
      SYMBOL.normalStale,
    ]);
  });
});

describe("sorting", () => {

  it("null sorts last both directions", async () => {
    const ascResult = await runScreen(
      db,
      screenQuerySchema.parse({
        conditions: [],
        sort: { field: "pe", direction: "asc" },
        columns: ["pe"],
      }),
    );
    expect(ascResult.rows.map((row) => row.symbol)).toEqual([
      SYMBOL.normalStale,
      SYMBOL.bank,
      SYMBOL.normalLive,
      SYMBOL.etf,
      SYMBOL.negativeEps,
      SYMBOL.suspended,
    ]);

    const descResult = await runScreen(
      db,
      screenQuerySchema.parse({
        conditions: [],
        sort: { field: "pe", direction: "desc" },
        columns: ["pe"],
      }),
    );
    expect(descResult.rows.map((row) => row.symbol)).toEqual([
      SYMBOL.normalLive,
      SYMBOL.normalStale,
      SYMBOL.bank,
      SYMBOL.etf,
      SYMBOL.negativeEps,
      SYMBOL.suspended,
    ]);
  });
});

describe("pagination and streaming", () => {
  it("pagination is stable", async () => {
    const baseInput = {
      conditions: [],
      sort: { field: "market_cap" as const, direction: "desc" as const },
      columns: ["price" as const],
    };

    const full = await runScreen(db, screenQuerySchema.parse(baseInput));
    expect(full.total).toBe(TOTAL_ELIGIBLE);
    expect(Object.keys(full.rows[0]?.values ?? {}).sort()).toEqual(["market_cap", "price"]);

    const page1 = await runScreen(
      db,
      screenQuerySchema.parse({ ...baseInput, limit: PAGE_LIMIT, offset: 0 }),
    );
    const page2 = await runScreen(
      db,
      screenQuerySchema.parse({ ...baseInput, limit: PAGE_LIMIT, offset: OFFSET_SECOND_PAGE }),
    );
    const page3 = await runScreen(
      db,
      screenQuerySchema.parse({ ...baseInput, limit: PAGE_LIMIT, offset: OFFSET_THIRD_PAGE }),
    );

    expect(page1.total).toBe(TOTAL_ELIGIBLE);
    expect(page2.total).toBe(TOTAL_ELIGIBLE);
    expect(page3.total).toBe(TOTAL_ELIGIBLE);

    const combined = [...page1.rows, ...page2.rows, ...page3.rows].map((row) => row.symbol);
    expect(combined).toEqual(full.rows.map((row) => row.symbol));
  });

  it("streamScreen yields all matching rows ignoring limit and offset", async () => {
    const query = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["price"],
      limit: STREAM_IGNORED_LIMIT,
      offset: STREAM_IGNORED_OFFSET,
    });

    const streamed = await collectStream(streamScreen(db, query));

    expect(streamed).toHaveLength(TOTAL_ELIGIBLE);
    expect(streamed.map((row) => row.symbol)).toEqual([
      SYMBOL.normalLive,
      SYMBOL.normalStale,
      SYMBOL.bank,
      SYMBOL.etf,
      SYMBOL.negativeEps,
      SYMBOL.suspended,
    ]);
  });
});

describe("snapshot availability", () => {
  it("getSnapshotAsOf returns max date and raises SnapshotMissingError when empty", async () => {
    expect(await getSnapshotAsOf(db)).toBe(SNAPSHOT_DATE);

    await sql`DELETE FROM gold.screener_snapshot`.execute(db);
    await expect(getSnapshotAsOf(db)).rejects.toBeInstanceOf(SnapshotMissingError);
  });

  it("missing snapshot raises SnapshotMissingError", async () => {
    await dropGoldSnapshotFixture(db);
    const query = screenQuerySchema.parse({
      conditions: [],
      sort: { field: "symbol", direction: "asc" },
      columns: ["price"],
    });

    const runError = await runScreen(db, query).catch((error: unknown) => error);
    expect(runError).toBeInstanceOf(SnapshotMissingError);
    expect((runError as SnapshotMissingError).cause).toMatchObject({ code: "42P01" });

    await expect(getSnapshotAsOf(db)).rejects.toBeInstanceOf(SnapshotMissingError);
    await expect(collectStream(streamScreen(db, query))).rejects.toBeInstanceOf(
      SnapshotMissingError,
    );
    await expect(runScreenOnHistory(db, query, SNAPSHOT_DATE)).rejects.toBeInstanceOf(
      SnapshotMissingError,
    );
    await expect(listHistoryDates(db, 1)).rejects.toBeInstanceOf(SnapshotMissingError);
  });
});

const HISTORY_DAY_1 = "2030-04-01";
const HISTORY_DAY_2 = "2030-04-02";
const HISTORY_DAY_MISSING = "2030-04-03";
const HISTORY_DAY2_SCRA_PRICE = 150_000;
const HISTORY_DAY2_SUS_EPS = 2_000;
const HISTORY_DATES_LIMIT_ALL = 10;

const SEED_HISTORY_ROWS: readonly SnapshotRowInput[] = [
  ...SEED_SNAPSHOT_ROWS.map((row) => ({ ...row, as_of: HISTORY_DAY_1 })),
  {
    as_of: HISTORY_DAY_2,
    symbol: SYMBOL.normalLive,
    exchange: "HOSE",
    kind: "stock",
    company_type: "normal",
    industry: "Technology",
    price_date: HISTORY_DAY_2,
    price: HISTORY_DAY2_SCRA_PRICE,
    issue_shares: SCRA_SHARES,
    eps_ttm: SCRA_EPS,
  },
  {
    as_of: HISTORY_DAY_2,
    symbol: SYMBOL.normalStale,
    exchange: "HNX",
    kind: "stock",
    company_type: "normal",
    industry: "Retail",
    price_date: HISTORY_DAY_2,
    price: SCRB_EOD_PRICE,
    issue_shares: SCRB_SHARES,
    eps_ttm: SCRB_EPS,
  },
  {
    as_of: HISTORY_DAY_2,
    symbol: SYMBOL.suspended,
    exchange: "UPCOM",
    kind: "stock",
    company_type: "normal",
    industry: "Industrial",
    price_date: HISTORY_DAY_2,
    price: 10_000,
    issue_shares: 500_000,
    eps_ttm: HISTORY_DAY2_SUS_EPS,
  },
  {
    as_of: HISTORY_DAY_2,
    symbol: SYMBOL.cw,
    exchange: "HOSE",
    kind: "cw",
    price_date: HISTORY_DAY_2,
    price: 2_000,
    eps_ttm: 1_000,
  },
];

describe("history snapshot queries", () => {
  it("runScreenOnHistory returns distinct sorted symbol sets per as_of date using EOD prices", async () => {
    await insertHistorySnapshotRows(db, SEED_HISTORY_ROWS);

    const query = screenQuerySchema.parse({
      conditions: [{ field: "pe", op: "lt", value: PE_FILTER_LIMIT }],
      sort: { field: "pe", direction: "desc" },
      columns: ["pe"],
      limit: STREAM_IGNORED_LIMIT,
      offset: STREAM_IGNORED_OFFSET,
    });

    // Day 1: SCRA EOD price 100k / EPS 10k = PE 10 (< 12), ignoring live price 120k (PE 12).
    expect(await runScreenOnHistory(db, query, HISTORY_DAY_1)).toEqual([
      SYMBOL.normalLive,
      SYMBOL.normalStale,
      SYMBOL.bank,
    ]);

    // Day 2: SCRA rose to 150k (PE 15, exits); SCRSUS EPS 2k (PE 5, enters); SCRCW excluded.
    expect(await runScreenOnHistory(db, query, HISTORY_DAY_2)).toEqual([
      SYMBOL.normalStale,
      SYMBOL.suspended,
    ]);

    expect(await runScreenOnHistory(db, query, HISTORY_DAY_MISSING)).toEqual([]);
  });

  it("listHistoryDates returns newest distinct dates descending and respects limit", async () => {
    await insertHistorySnapshotRows(db, SEED_HISTORY_ROWS);

    expect(await listHistoryDates(db, HISTORY_DATES_LIMIT_ALL)).toEqual([
      HISTORY_DAY_2,
      HISTORY_DAY_1,
    ]);
    expect(await listHistoryDates(db, 1)).toEqual([HISTORY_DAY_2]);
    expect(await listHistoryDates(db, 0)).toEqual([]);
  });
});
