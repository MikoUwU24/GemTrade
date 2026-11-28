import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import { closeDb, createDb } from "@gemtrade/db";
import { basePolicy } from "@gemtrade/trading-core";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestUsers,
  ensureBaseAccount,
  loadPriceLimits,
  loadRuleSet,
  loadTradableInstrument,
  readBalances,
  reconcileAccount,
} from "@gemtrade/trading-store";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMatcher } from "./matcher/matcher.js";
import { placeTestOrder, silentLog, TEST_DATABASE_URL, TEST_VALKEY_DB, TEST_VALKEY_URL } from "./matcher/test-support.js";
import { SettlementTrigger } from "./settlement.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = resolve(HERE, "fixtures/fpt-2026-11-23-1m.json");
const DOMAIN = "wk-replay.example";
const SYMBOL = "FPT";
const TRADE_DATE = "2026-11-23";
const D1_DATE = "2026-11-24";
const D2_DATE = "2026-11-25";
const BUY_PLACED_AT = new Date("2026-11-23T02:20:30.000Z"); // 09:20:30 VN
const BUY_QTY = 100;
const BUY_LIMIT = 44_500;
const SELL_LIMIT = 46_000;
const WAIT_DRAIN_MS = 400;
const D2_OPEN = 45_900;
const D2_HIGH = 46_100;
const D2_LOW = 45_850;
const D2_CLOSE = 46_050;
const D2_VOL = 5_000;
const D2_BAR_VALUES = [D2_OPEN, D2_HIGH, D2_LOW, D2_CLOSE, D2_VOL] as const;

type BarTuple = readonly [number, number, number, number, number, number];

const db = createDb(TEST_DATABASE_URL);
const redis = new Redis(TEST_VALKEY_URL);
const sub = new Redis(TEST_VALKEY_URL);

let createdFptInstrument = false;
let accountId = "";
let buyOrderId = "";
let fixture: BarTuple[] = [];
let expectedBar: BarTuple;

async function xaddFixture(stream: string, bars: readonly BarTuple[]): Promise<void> {
  for (const bar of bars) {
    await redis.xadd(stream, "*", "v", "1", "sym", SYMBOL, "b", JSON.stringify(bar), "closed", "true");
  }
}

beforeAll(async () => {
  fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as BarTuple[];
  const eligibleStart = Date.parse("2026-11-23T09:21:00+07:00");
  expectedBar = fixture.find(([start, , , low]) => start >= eligibleStart && low <= BUY_LIMIT)!;

  await redis.select(TEST_VALKEY_DB);
  await sub.select(TEST_VALKEY_DB);
  await deleteTestUsers(db, DOMAIN);

  const existing = await db.selectFrom("instruments").select("symbol").where("symbol", "=", SYMBOL).executeTakeFirst();
  if (existing === undefined) {
    await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
    createdFptInstrument = true;
  }
  await db.deleteFrom("reference_prices").where("symbol", "=", SYMBOL).where("trading_date", "in", [TRADE_DATE, D2_DATE]).execute();
  await db
    .insertInto("reference_prices")
    .values([
      { symbol: SYMBOL, trading_date: TRADE_DATE, ref: 44_900, ceil: 48_000, floor: 41_800, source: "test" },
      { symbol: SYMBOL, trading_date: D2_DATE, ref: 46_850, ceil: 50_100, floor: 43_600, source: "test" },
    ])
    .execute();

  const userId = await createVerifiedTestUser(db, `r1@${DOMAIN}`);
  accountId = (await ensureBaseAccount(db, { userId, now: BUY_PLACED_AT })).id;
  const rules = await loadRuleSet(db, TRADE_DATE);
  buyOrderId = await placeTestOrder(db, {
    accountId, symbol: SYMBOL, side: "buy", type: "LO", quantity: BUY_QTY, limitPrice: BUY_LIMIT,
    placedAt: BUY_PLACED_AT, tradingDate: TRADE_DATE, rules,
  });

  const stream = `test:bars:${randomUUID()}`;
  const group = `g-${randomUUID()}`;
  await redis.xgroup("CREATE", stream, group, "0", "MKSTREAM");
  await xaddFixture(stream, fixture);

  const controller = new AbortController();
  const run = runMatcher(
    {
      db, redis, subscriber: sub, rules: (d) => loadRuleSet(db, d),
      now: () => BUY_PLACED_AT, marketClockMode: "replay", log: silentLog,
      stream, group, consumer: "replay-1", blockMs: 50, graceMs: 0,
      channels: { tradeOrders: `test:to:${randomUUID()}`, sysSession: `test:sys:${randomUUID()}` },
    },
    controller.signal,
  );
  await new Promise((r) => setTimeout(r, WAIT_DRAIN_MS));
  controller.abort();
  await run;
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await db.deleteFrom("reference_prices").where("symbol", "=", SYMBOL).where("trading_date", "in", [TRADE_DATE, D2_DATE]).execute();
  if (createdFptInstrument) {
    await db.deleteFrom("instruments").where("symbol", "=", SYMBOL).execute();
  }
  await sub.quit();
  await redis.quit();
  await closeDb(db);
});

describe("replay-day FPT 2026-11-23", () => {
  it("fills on exactly the first bar whose low touches 44,500", async () => {
    const fillRows = await db.selectFrom("fills").select(["bar_ts", "qty", "price", "fee", "tax"]).where("order_id", "=", buyOrderId).execute();
    const expectedFee = 6_675;
    expect(fillRows.map((r) => ({ barTs: r.bar_ts.toISOString(), quantity: r.qty, price: r.price, fee: r.fee, tax: r.tax }))).toEqual([
      { barTs: new Date(expectedBar[0]).toISOString(), quantity: BUY_QTY, price: BUY_LIMIT, fee: expectedFee, tax: 0 },
    ]);
  });

  it("charges the §6.4 fee and leaves the ledger balanced", async () => {
    const cashRow = await db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(cashRow).toEqual({ available: 995_543_325, held: 0 });
    const pos = await db.selectFrom("positions").select(["qty_pending", "qty_available", "avg_cost"]).where("account_id", "=", accountId).where("symbol", "=", SYMBOL).executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_pending: BUY_QTY, qty_available: 0, avg_cost: 44_567 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("D+1 (2026-11-24): selling the FPT is rejected, the shares are still pending", async () => {
    const trigger = new SettlementTrigger({ db, log: silentLog });
    await trigger.onMarketTime(new Date(`${D1_DATE}T03:00:00.000Z`));
    const rules = await loadRuleSet(db, D1_DATE);
    const instrument = (await loadTradableInstrument(db, SYMBOL))!;
    const limits = (await loadPriceLimits(db, { instrument, tradingDate: TRADE_DATE, rules }))!;
    const balances = await db.transaction().execute((trx) => readBalances(trx, { accountId, symbol: SYMBOL }));
    const sellResult = basePolicy.checkOrder({
      draft: { side: "sell", type: "LO", quantity: BUY_QTY, limitPrice: SELL_LIMIT },
      instrument, phase: "CONT", limits, rules, balances,
    });
    expect(sellResult).toMatchObject({ ok: false, code: "ORDER_POSITION_INSUFFICIENT" });
  });
});

describe("replay-day FPT D+2 settlement & sell", () => {
  it("D+2 (2026-11-25): settlement makes 100 FPT sellable; a sell fills with fee and sell tax", async () => {
    const trigger = new SettlementTrigger({ db, log: silentLog });
    await trigger.onMarketTime(new Date(`${D2_DATE}T02:00:00.000Z`));
    const settledPos = await db.selectFrom("positions").select(["qty_pending", "qty_available"]).where("account_id", "=", accountId).where("symbol", "=", SYMBOL).executeTakeFirstOrThrow();
    expect(settledPos).toEqual({ qty_pending: 0, qty_available: BUY_QTY });

    const rules = await loadRuleSet(db, D2_DATE);
    const sellPlacedAt = new Date(`${D2_DATE}T03:00:30.000Z`);
    const sellId = await placeTestOrder(db, {
      accountId, symbol: SYMBOL, side: "sell", type: "LO", quantity: BUY_QTY, limitPrice: SELL_LIMIT,
      placedAt: sellPlacedAt, tradingDate: D2_DATE, rules,
    });

    const stream = `test:bars:${randomUUID()}`;
    const group = `g-${randomUUID()}`;
    await redis.xgroup("CREATE", stream, group, "0", "MKSTREAM");
    const barTs = Date.parse(`${D2_DATE}T10:01:00+07:00`);
    await xaddFixture(stream, [[barTs, ...D2_BAR_VALUES]]);

    const controller = new AbortController();
    const run = runMatcher(
      {
        db, redis, subscriber: sub, rules: (d) => loadRuleSet(db, d),
        now: () => sellPlacedAt, marketClockMode: "replay", log: silentLog,
        stream, group, consumer: "replay-2", blockMs: 50, graceMs: 0,
        channels: { tradeOrders: `test:to:${randomUUID()}`, sysSession: `test:sys:${randomUUID()}` },
      },
      controller.signal,
    );
    await new Promise((r) => setTimeout(r, WAIT_DRAIN_MS));
    controller.abort();
    await run;

    const sellFills = await db.selectFrom("fills").select(["bar_ts", "qty", "price", "fee", "tax"]).where("order_id", "=", sellId).execute();
    expect(sellFills.map((r) => ({ barTs: r.bar_ts.toISOString(), quantity: r.qty, price: r.price, fee: r.fee, tax: r.tax }))).toEqual([
      { barTs: new Date(barTs).toISOString(), quantity: BUY_QTY, price: SELL_LIMIT, fee: 6_900, tax: 4_600 },
    ]);
    const cashRow = await db.selectFrom("cash_balances").select(["available", "held"]).where("account_id", "=", accountId).executeTakeFirstOrThrow();
    expect(cashRow).toEqual({ available: 1_000_131_825, held: 0 });
    const finalPos = await db.selectFrom("positions").select(["qty_available", "qty_held", "qty_pending", "avg_cost"]).where("account_id", "=", accountId).where("symbol", "=", SYMBOL).executeTakeFirstOrThrow();
    expect(finalPos).toEqual({ qty_available: 0, qty_held: 0, qty_pending: 0, avg_cost: 44_567 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });
});
