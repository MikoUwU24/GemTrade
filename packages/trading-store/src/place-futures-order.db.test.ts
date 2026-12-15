import { closeDb, createDb } from "@gemtrade/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type BaseOrderDraft,
  ensurePersonalAccounts,
  freezeAccount,
  type FuturesOrderContext,
  loadPriceLimits,
  loadRuleSet,
  loadTradableInstrument,
  lockAccount,
  placeFuturesOrderInTx,
  seedTestFuturesPosition,
} from "./index.js";
import {
  createTestFutureContract,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-place-futures.example";
const PREFIX = "PFO";
const FUT = `${PREFIX}F1`;
const MISSING_FUT = `${PREFIX}MISSING`;
const DATE = "2030-03-04";
const LAST_TRADING_DATE = "2030-03-21";
const NOW = new Date("2030-03-04T03:00:00.000Z");

const REF_PRICE = 13_000;
const CEIL_PRICE = 13_910;
const FLOOR_PRICE = 12_090;
const OVER_MARGIN_QTY = 23;
const SHORT_QTY = 2;
const EXPECTED_SHORT_NET_QTY = -2;
const HTTP_CONFLICT = 409;
const HTTP_UNPROCESSABLE = 422;

const db = createDb(TEST_DATABASE_URL);

async function accounts(name: string) {
  const userId = await createVerifiedTestUser(db, `${name}@${DOMAIN}`);
  return ensurePersonalAccounts(db, { userId, now: NOW });
}

async function context(): Promise<FuturesOrderContext> {
  const instrument = (await loadTradableInstrument(db, FUT))!;
  const rules = await loadRuleSet(db, DATE);
  const limits = (await loadPriceLimits(db, { instrument, tradingDate: DATE, rules }))!;
  return { instrument, rules, limits, phase: "CONT" };
}

async function placeInTx(
  accountId: string,
  draft: BaseOrderDraft,
  origin: "user" | "conditional" = "user",
) {
  const orderContext = await context();
  return db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, accountId);
    return placeFuturesOrderInTx(trx, {
      account,
      context: orderContext,
      fingerprint: `fp-${draft.clientOrderId}`,
      now: NOW,
      tradingDate: DATE,
      marks: new Map(),
      requestedSymbol: null,
      origin,
      draft,
    });
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestFutureContract(db, { symbol: FUT, lastTradingDate: LAST_TRADING_DATE });
  await db
    .insertInto("reference_prices")
    .values({
      symbol: FUT,
      trading_date: DATE,
      ref: REF_PRICE,
      ceil: CEIL_PRICE,
      floor: FLOOR_PRICE,
      source: "dnse",
    })
    .execute();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("placeFuturesOrderInTx", () => {
  it("places a futures LO with margin_price and origin, without a hold journal", async () => {
    const { derivatives } = await accounts("ok");
    const placed = await placeInTx(
      derivatives.id,
      { clientOrderId: "pfo-1", side: "buy", type: "LO", quantity: 1, limitPrice: REF_PRICE },
      "conditional",
    );

    expect(placed).toMatchObject({
      ok: true,
      order: {
        market: "DERIVATIVES",
        margin_price: REF_PRICE,
        origin: "conditional",
        held_cash_remaining: 0,
      },
    });
    const holdJournals = await db
      .selectFrom("ledger_journals")
      .select("id")
      .where("account_id", "=", derivatives.id)
      .where("kind", "=", "order_hold")
      .execute();
    expect(holdJournals).toHaveLength(0);
  });

  it("returns ORDER_MARGIN_INSUFFICIENT as a result instead of throwing", async () => {
    const { derivatives } = await accounts("poor");
    const placed = await placeInTx(derivatives.id, {
      clientOrderId: "pfo-2",
      side: "buy",
      type: "LO",
      quantity: OVER_MARGIN_QTY,
      limitPrice: REF_PRICE,
    });

    expect(placed).toMatchObject({ ok: false, status: HTTP_UNPROCESSABLE, code: "ORDER_MARGIN_INSUFFICIENT" });
  });

  it("returns 409 ACCOUNT_STATUS_INACTIVE for a frozen account", async () => {
    const { derivatives } = await accounts("frozen");
    await db.transaction().execute(async (trx) => freezeAccount(trx, derivatives.id));
    const placed = await placeInTx(derivatives.id, {
      clientOrderId: "pfo-3",
      side: "buy",
      type: "LO",
      quantity: 1,
      limitPrice: REF_PRICE,
    });

    expect(placed).toMatchObject({ ok: false, status: HTTP_CONFLICT, code: "ACCOUNT_STATUS_INACTIVE" });
  });
});

describe("seedTestFuturesPosition", () => {
  it("opens a short of 2", async () => {
    const { derivatives } = await accounts("short");
    await seedTestFuturesPosition(db, {
      accountId: derivatives.id,
      symbol: FUT,
      side: "sell",
      quantity: SHORT_QTY,
      price: REF_PRICE,
      tradingDate: DATE,
      occurredAt: NOW,
    });

    const row = await db
      .selectFrom("futures_positions")
      .select("net_qty")
      .where("account_id", "=", derivatives.id)
      .executeTakeFirstOrThrow();
    expect(row.net_qty).toBe(EXPECTED_SHORT_NET_QTY);
  });

  it("throws when future_details is missing", async () => {
    const { derivatives } = await accounts("missing-contract");
    await expect(
      seedTestFuturesPosition(db, {
        accountId: derivatives.id,
        symbol: MISSING_FUT,
        side: "buy",
        quantity: 1,
        price: REF_PRICE,
        tradingDate: DATE,
        occurredAt: NOW,
      }),
    ).rejects.toThrow(`seedTestFuturesPosition: ${MISSING_FUT} has no future_details; call createTestFutureContract first.`);
  });
});
