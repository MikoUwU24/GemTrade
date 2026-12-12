import { STATEMENT_PERIOD_LIMIT, type DividendsResponse, type PeersResponse, type ShareholdersResponse, type StatementsResponse } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { createTestInstrument, deleteTestInstruments } from "@gemtrade/trading-store";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, buildApp } from "../app.js";
import { FakeMailer, inertSubscriber } from "../auth/test-support.js";
import { createGoldSnapshotFixture, insertSnapshotRows } from "../screener/test-support.js";

const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
const TEST_VALKEY_URL = process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15";
const TEST_VALKEY_DB = 15;
const PREFIX = "WFUN";
const SELF = `${PREFIX}A`;
const BANK = `${PREFIX}B`;
const LONE = `${PREFIX}N`;
const SMALL_PEERS = [`${PREFIX}P1`, `${PREFIX}P2`, `${PREFIX}P3`];
const FIFTH = `${PREFIX}P4`;
const INDUSTRY = "Ngành thử WFUN";
const NOW = new Date("2030-03-08T10:02:00+07:00");
const YEARS = ["2020", "2021", "2022", "2023", "2024", "2025"];
const QUARTER_COUNT = 22;
const QUARTERS_PER_YEAR = 4;
const FIRST_QUARTER_YEAR = 2025;
const REVENUE = 1_234_500_000_000;
const HTTP = { ok: 200, notFound: 404 } as const;
const BANK_INTEREST = 999;
const PE = { self: 10, p1: 12, p2: 14, p3: 16, p4: 18 } as const;

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
let app: FastifyInstance;

async function get(url: string) {
  return app.inject({ method: "GET", url: `${API_PREFIX}${url}` });
}

function statementRow(input: { readonly symbol: string; readonly periodType: string; readonly year: number; readonly quarter: number; readonly itemCode: string; readonly value: string }) {
  return {
    symbol: input.symbol,
    period_type: input.periodType,
    fiscal_year: input.year,
    fiscal_quarter: input.quarter,
    statement: "income_statement",
    item_code: input.itemCode,
    value: input.value,
    public_date: `${String(input.year + 1)}-01-20`,
  };
}

async function seedStatements(): Promise<void> {
  const yearly = YEARS.map((year) => statementRow({ symbol: SELF, periodType: "year", year: Number(year), quarter: 0, itemCode: "isa3", value: String(REVENUE + Number(year)) }));
  const quarterly = Array.from({ length: QUARTER_COUNT }, (_, index) =>
    statementRow({
      symbol: SELF,
      periodType: "quarter",
      year: FIRST_QUARTER_YEAR - Math.floor(index / QUARTERS_PER_YEAR),
      quarter: QUARTERS_PER_YEAR - (index % QUARTERS_PER_YEAR),
      itemCode: "isa3",
      value: String(REVENUE),
    }),
  );
  const fractional = statementRow({ symbol: SELF, periodType: "year", year: 2025, quarter: 0, itemCode: "isa22", value: "12.5" });
  const bank = statementRow({ symbol: BANK, periodType: "year", year: 2025, quarter: 0, itemCode: "isb27", value: String(BANK_INTEREST) });
  await db.insertInto("financial_statements").values([...yearly, ...quarterly, fractional, bank]).execute();
}

async function seedProfilesAndPeers(): Promise<void> {
  const profiles = [
    { symbol: SELF, company_type: "normal", industry: INDUSTRY },
    { symbol: BANK, company_type: "bank", industry: "Ngân hàng WFUN" },
    { symbol: LONE, company_type: "normal", industry: null },
    ...[...SMALL_PEERS, FIFTH].map((symbol) => ({ symbol, company_type: "normal", industry: INDUSTRY })),
  ];
  await db.insertInto("company_profiles").values(profiles.map((row) => ({ ...row, source: "test" }))).execute();
  await createGoldSnapshotFixture(db);
  await insertSnapshotRows(db, [
    { symbol: SELF, pe: PE.self, industry: INDUSTRY, latest_fiscal_year: 2025, latest_fiscal_quarter: 4 },
    { symbol: SMALL_PEERS[0] ?? "", pe: PE.p1, industry: INDUSTRY },
    { symbol: SMALL_PEERS[1] ?? "", pe: PE.p2, industry: INDUSTRY },
    { symbol: SMALL_PEERS[2] ?? "", pe: PE.p3, industry: INDUSTRY },
    { symbol: FIFTH, pe: null, industry: INDUSTRY },
  ]);
}

async function seedHoldersAndDividends(): Promise<void> {
  await db
    .insertInto("company_shareholders")
    .values([
      { symbol: SELF, owner_name: "Nhỏ", quantity: 10, percentage: "0.010000", public_date: "2030-01-02" },
      { symbol: SELF, owner_name: "Lớn", quantity: 90, percentage: "0.090000", public_date: "2030-01-02" },
    ])
    .execute();
  await db
    .insertInto("corporate_actions")
    .values([
      { symbol: SELF, kind: "cash_dividend", ex_date: "2029-06-10", record_date: "2029-06-11", payment_date: "2029-07-01", cash_per_share: 2000, source: "dnse", status: "confirmed" },
      { symbol: SELF, kind: "stock_dividend", ex_date: "2029-09-10", ratio_numerator: 15, ratio_denominator: 100, source: "dnse", status: "single_source" },
      { symbol: SELF, kind: "bonus_shares", ex_date: "2029-10-10", ratio_numerator: 1, ratio_denominator: 10, source: "dnse", status: "confirmed" },
    ])
    .execute();
}

async function wipe(): Promise<void> {
  const like = `${PREFIX}%`;
  await db.deleteFrom("corporate_actions").where("symbol", "like", like).execute();
  await db.deleteFrom("company_shareholders").where("symbol", "like", like).execute();
  await db.deleteFrom("financial_statements").where("symbol", "like", like).execute();
  await db.deleteFrom("company_profiles").where("symbol", "like", like).execute();
  await sql`DELETE FROM gold.screener_snapshot WHERE symbol LIKE ${like}`.execute(db).catch(() => undefined);
}

beforeAll(async () => {
  await redis.select(TEST_VALKEY_DB);
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [SELF, BANK, LONE, ...SMALL_PEERS, FIFTH]) await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  await seedProfilesAndPeers();
  await seedStatements();
  await seedHoldersAndDividends();
  app = buildApp({ db, redis, subscriber: inertSubscriber(), mailer: new FakeMailer(), clock: () => NOW, marketClock: () => NOW, appOrigin: "http://app.test" });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await wipe();
  await deleteTestInstruments(db, PREFIX);
  await redis.quit();
  await closeDb(db);
});

describe("GET /fundamentals/:symbol/statements (F-25, BR-131)", () => {
  it("returns the 5 newest years with fiscalQuarter 0, source and public dates", async () => {
    const res = await get(`/fundamentals/${SELF}/statements?period=year`);
    expect(res.statusCode).toBe(HTTP.ok);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    const body = res.json<StatementsResponse>();
    expect(body).toMatchObject({ source: "Vietcap", period: "year", companyType: "normal" });
    expect(body.periods.map((period) => `${String(period.fiscalYear)}/${String(period.fiscalQuarter)}`)).toEqual(["2025/0", "2024/0", "2023/0", "2022/0", "2021/0"]);
    expect(body.periods[0]?.publicDate).toBe("2026-01-20");
    const revenue = body.rows.find((row) => row.itemCode === "isa3");
    expect(revenue?.label).toBe("Doanh thu thuần");
    expect(revenue?.values[0]).toBe(REVENUE + Number("2025"));
    expect(body.rows.find((row) => row.itemCode === "isa22")?.values[0]).toBeNull();
  });

  it("caps quarters at 20 newest first and uses the bank rows for a bank", async () => {
    const quarters = (await get(`/fundamentals/${SELF}/statements?period=quarter`)).json<StatementsResponse>();
    expect(quarters.periods).toHaveLength(STATEMENT_PERIOD_LIMIT.quarter);
    expect(quarters.periods[0]).toMatchObject({ fiscalYear: 2025, fiscalQuarter: 4 });
    const bank = (await get(`/fundamentals/${BANK}/statements?period=year`)).json<StatementsResponse>();
    expect(bank.companyType).toBe("bank");
    expect(bank.rows.map((row) => row.itemCode)).toContain("bsb103");
    expect(bank.rows.find((row) => row.itemCode === "isb27")?.values).toEqual([BANK_INTEREST]);
  });

  it("answers 404 FUNDAMENTALS_NOT_FOUND for an unknown symbol", async () => {
    const res = await get(`/fundamentals/${PREFIX}ZZ/statements?period=year`);
    expect(res.statusCode).toBe(HTTP.notFound);
    expect(res.json()).toMatchObject({ code: "FUNDAMENTALS_NOT_FOUND" });
  });
});

describe("GET /fundamentals/:symbol/peers (F-25, BR-131, RF9)", () => {
  it("has no median with 4 valued peers, then a median once a fifth has a value", async () => {
    const four = (await get(`/fundamentals/${SELF}/peers`)).json<PeersResponse>();
    expect(four).toMatchObject({ industry: INDUSTRY, source: "Vietcap", medianReason: "fewer_than_5", reason: null });
    expect(four.median.pe).toBeNull();
    expect(four.peers.find((peer) => peer.symbol === SELF)?.self).toBe(true);
    expect(four.period).toBe("Q4/2025");

    await sql`UPDATE gold.screener_snapshot SET pe = ${PE.p4} WHERE symbol = ${FIFTH}`.execute(db);
    const five = (await get(`/fundamentals/${SELF}/peers`)).json<PeersResponse>();
    expect(five.median.pe).toBe(PE.p2);
    // P/B has no values at all, so its median stays null and the shared reason still applies.
    expect(five.median.pb).toBeNull();
    expect(five.medianReason).toBe("fewer_than_5");
  });

  it("returns no peers and a reason when the industry is unknown", async () => {
    const body = (await get(`/fundamentals/${LONE}/peers`)).json<PeersResponse>();
    expect(body).toMatchObject({ peers: [], reason: "no_industry", industry: null });
  });
});

describe("GET /fundamentals/:symbol/shareholders and /dividends (F-25, BR-130)", () => {
  it("sorts holders by percentage desc", async () => {
    const body = (await get(`/fundamentals/${SELF}/shareholders`)).json<ShareholdersResponse>();
    expect(body.items.map((item) => `${item.ownerName} ${String(item.percentage)}`)).toEqual(["Lớn 0.09", "Nhỏ 0.01"]);
    expect(body.source).toBe("Vietcap");
  });

  it("lists cash and stock dividends newest first, without bonus shares", async () => {
    const body = (await get(`/fundamentals/${SELF}/dividends`)).json<DividendsResponse>();
    expect(body.items).toEqual([
      { kind: "stock_dividend", exDate: "2029-09-10", recordDate: null, paymentDate: null, cashPerShare: null, ratioNumerator: 15, ratioDenominator: 100, source: "dnse" },
      { kind: "cash_dividend", exDate: "2029-06-10", recordDate: "2029-06-11", paymentDate: "2029-07-01", cashPerShare: 2000, ratioNumerator: null, ratioDenominator: null, source: "dnse" },
    ]);
  });

  it("answers 404 FUNDAMENTALS_NOT_FOUND on all fundamentals endpoints for AAPL.US", async () => {
    await db
      .insertInto("instruments")
      .values({ symbol: "AAPL.US", exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
      .onConflict((oc) => oc.column("symbol").doNothing())
      .execute();
    try {
      for (const endpoint of ["statements", "peers", "shareholders", "dividends"]) {
        const res = await get(`/fundamentals/AAPL.US/${endpoint}`);
        expect(res.statusCode).toBe(HTTP.notFound);
        expect(res.json()).toMatchObject({ code: "FUNDAMENTALS_NOT_FOUND" });
      }
    } finally {
      await db.deleteFrom("instruments").where("symbol", "=", "AAPL.US").execute();
    }
  });
});
