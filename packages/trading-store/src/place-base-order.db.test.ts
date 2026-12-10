import { closeDb, createDb } from "@gemtrade/db";
import { orderRequestFingerprint } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ensurePersonalAccounts,
  freezeAccount,
  loadPriceLimits,
  loadRuleSet,
  loadTradableInstrument,
  lockAccount,
  placeBaseOrderInTx,
} from "./index.js";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const DOMAIN = "ts-place-base.example";
const PREFIX = "TSPB";
const SYMBOL = `${PREFIX}1`;
const TRADE_DATE = "2030-01-07";
const NOW = new Date("2030-01-07T03:00:00.000Z");
const BUY_PRICE = 44_500;
const QTY = 100;
const REF_PRICE = 45_000;
const CEIL_PRICE = 48_150;
const FLOOR_PRICE = 41_850;

const db = createDb(TEST_DATABASE_URL);

async function place(
  accountId: string,
  draft: { clientOrderId: string; side: "buy" | "sell"; type: "LO" | "MKT"; quantity: number; limitPrice: number | null },
  origin: "user" | "conditional" = "user",
) {
  const instrument = (await loadTradableInstrument(db, SYMBOL))!;
  const rules = await loadRuleSet(db, TRADE_DATE);
  const limits = (await loadPriceLimits(db, { tradingDate: TRADE_DATE, instrument, rules }))!;
  return db.transaction().execute(async (trx) => {
    const account = await lockAccount(trx, accountId);
    return placeBaseOrderInTx(trx, {
      account,
      draft,
      context: { instrument, phase: "CONT", limits, rules },
      fingerprint: orderRequestFingerprint({ symbol: SYMBOL, ...draft }),
      now: NOW,
      tradingDate: TRADE_DATE,
      origin,
    });
  });
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("reference_prices")
    .values({ symbol: SYMBOL, trading_date: TRADE_DATE, ref: REF_PRICE, ceil: CEIL_PRICE, floor: FLOOR_PRICE, source: "dnse" })
    .execute();
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("placeBaseOrderInTx", () => {
  it("returns 409 ACCOUNT_STATUS_INACTIVE for a frozen account and inserts nothing", async () => {
    const userId = await createVerifiedTestUser(db, `frozen@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });
    await db.transaction().execute(async (trx) => freezeAccount(trx, base.id));

    const result = await place(base.id, { clientOrderId: "frozen-1", side: "buy", type: "LO", quantity: QTY, limitPrice: BUY_PRICE });

    expect(result).toMatchObject({ ok: false, status: 409, code: "ACCOUNT_STATUS_INACTIVE" });
    const orders = await db.selectFrom("orders").select("id").where("account_id", "=", base.id).execute();
    expect(orders).toHaveLength(0);
  });

  it("returns 422 ORDER_POSITION_INSUFFICIENT (the basePolicy code) for a sell without a position", async () => {
    const userId = await createVerifiedTestUser(db, `nopos@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });

    const result = await place(base.id, { clientOrderId: "sell-1", side: "sell", type: "LO", quantity: QTY, limitPrice: BUY_PRICE });

    expect(result).toMatchObject({ ok: false, status: 422, code: "ORDER_POSITION_INSUFFICIENT" });
  });

  it("inserts one LO buy order with the given origin and one hold:<id> journal", async () => {
    const userId = await createVerifiedTestUser(db, `ok@${DOMAIN}`);
    const { base } = await ensurePersonalAccounts(db, { userId, now: NOW });

    const result = await place(
      base.id,
      { clientOrderId: "cond-buy-1", side: "buy", type: "LO", quantity: QTY, limitPrice: BUY_PRICE },
      "conditional",
    );

    expect(result.ok).toBe(true);
    const order = result.ok ? result.order : undefined;
    expect(order).toMatchObject({ client_order_id: "cond-buy-1", origin: "conditional", qty: QTY, limit_price: BUY_PRICE });
    const journals = await db
      .selectFrom("ledger_journals")
      .select("idempotency_key")
      .where("account_id", "=", base.id)
      .where("kind", "=", "order_hold")
      .execute();
    expect(journals.map((journal) => journal.idempotency_key)).toEqual([`hold:${order!.id}`]);
  });
});
