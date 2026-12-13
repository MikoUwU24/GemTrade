import { closeDb, createDb } from "@gemtrade/db";
import { SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureBaseAccount, openInternationalAccount, postJournal, reconcileAccount, settleAccount, settleDueSecurities } from "./index.js";
import { createTestInstrument, createVerifiedTestUser, deleteTestInstruments, deleteTestUsers, TEST_DATABASE_URL } from "./test-support.js";

const DOMAIN = "ts-settle.example";
const PREFIX = "TSST_";
const SYMBOL = `${PREFIX}FPT`;
const US_SYMBOL = `${PREFIX}AAPL.US`;
const SETTLE_NEXT_DAY = "2026-11-24";
const INITIAL_USD_CENTS = 10_000_000;
const US_SETTLE_QTY = 10;
const db = createDb(TEST_DATABASE_URL);
const NOW = new Date("2026-11-23T03:00:00.000Z");

let accountId = "";
let cleanAccountId = "";

async function addPendingLot(targetAccountId: string, key: string, availableOn: string): Promise<void> {
  await db.transaction().execute((trx) =>
    postJournal(trx, {
      accountId: targetAccountId,
      kind: "order_fill",
      refType: "order",
      refId: "00000000-0000-0000-0000-000000000010",
      tradingDate: "2026-11-23",
      occurredAt: NOW,
      idempotencyKey: key,
      postings: [
        { accountId: targetAccountId, bucket: "sec.pending", unit: SYMBOL, amount: 100, availableOn },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: SYMBOL, amount: -100, availableOn: null },
      ],
    }),
  );
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await createTestInstrument(db, { symbol: SYMBOL, exchange: "HOSE", kind: "stock" });
  await db
    .insertInto("instruments")
    .values({ symbol: US_SYMBOL, exchange: "NASDAQ", name: "Test US Stock", kind: "stock", price_scale: 2, market: "us", currency: "USD", status: "listed" })
    .onConflict((oc) => oc.column("symbol").doNothing())
    .execute();
  const u1 = await createVerifiedTestUser(db, `u1@${DOMAIN}`);
  const u2 = await createVerifiedTestUser(db, `u2@${DOMAIN}`);
  accountId = (await ensureBaseAccount(db, { userId: u1, now: NOW })).id;
  cleanAccountId = (await ensureBaseAccount(db, { userId: u2, now: NOW })).id;
  await addPendingLot(accountId, "seed:pending:1", "2026-11-25");
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

describe("settlement", () => {
  it("settleAccount moves due lots to available and is idempotent for the same date", async () => {
    expect(await settleAccount(db, { accountId, tradingDate: "2026-11-24", now: NOW })).toBe(false);
    expect(await settleAccount(db, { accountId, tradingDate: "2026-11-25", now: NOW })).toBe(true);
    expect(await settleAccount(db, { accountId, tradingDate: "2026-11-25", now: NOW })).toBe(false);

    const pos = await db
      .selectFrom("positions")
      .select(["qty_pending", "qty_available"])
      .where("account_id", "=", accountId)
      .where("symbol", "=", SYMBOL)
      .executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_pending: 0, qty_available: 100 });

    const countRow = await db
      .selectFrom("ledger_journals")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("account_id", "=", accountId)
      .where("kind", "=", "settlement")
      .executeTakeFirstOrThrow();
    expect(Number(countRow.count)).toBe(1);
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("a later run date settles a lot added after that day's run", async () => {
    await addPendingLot(accountId, "seed:pending:2", "2026-11-25");
    expect(await settleAccount(db, { accountId, tradingDate: "2026-11-26", now: NOW })).toBe(true);
    const pos = await db
      .selectFrom("positions")
      .select(["qty_pending", "qty_available"])
      .where("account_id", "=", accountId)
      .where("symbol", "=", SYMBOL)
      .executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_pending: 0, qty_available: 200 });
    expect(await reconcileAccount(db, accountId)).toEqual([]);
  });

  it("settleDueSecurities skips accounts without pending shares", async () => {
    await addPendingLot(cleanAccountId, "seed:pending:3", "2026-11-27");
    expect(await settleDueSecurities(db, { tradingDate: "2026-11-27", now: NOW })).toEqual({
      accountsChecked: 1,
      journalsPosted: 1,
    });
    expect(await settleDueSecurities(db, { tradingDate: "2026-11-27", now: NOW })).toEqual({
      accountsChecked: 0,
      journalsPosted: 0,
    });
  });
});

describe("international market settlement isolation", () => {
  it("settleDueSecurities isolates market='vn' from market='us' international accounts", async () => {
    const intlUserId = await createVerifiedTestUser(db, `u3@${DOMAIN}`);
    const intlAccountId = (
      await openInternationalAccount(db, { userId: intlUserId, initialCash: INITIAL_USD_CENTS, now: NOW })
    ).id;
    await db.transaction().execute((trx) =>
      postJournal(trx, {
        accountId: intlAccountId,
        kind: "order_fill",
        refType: "order",
        refId: "00000000-0000-0000-0000-000000000011",
        tradingDate: "2026-11-23",
        occurredAt: NOW,
        idempotencyKey: `seed:intl:${intlAccountId}`,
        postings: [
          { accountId: intlAccountId, bucket: "sec.pending", unit: US_SYMBOL, amount: US_SETTLE_QTY, availableOn: SETTLE_NEXT_DAY },
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: US_SYMBOL, amount: -US_SETTLE_QTY, availableOn: null },
        ],
      }),
    );

    // Settling VN on 2026-11-24 must NOT settle the international account.
    await settleDueSecurities(db, { tradingDate: SETTLE_NEXT_DAY, now: NOW, market: "vn" });
    const posBefore = await db
      .selectFrom("positions")
      .select(["qty_pending", "qty_available"])
      .where("account_id", "=", intlAccountId)
      .where("symbol", "=", US_SYMBOL)
      .executeTakeFirstOrThrow();
    expect(posBefore).toEqual({ qty_pending: US_SETTLE_QTY, qty_available: 0 });

    // Settling US on 2026-11-24 settles the international account cleanly.
    const usRun = await settleDueSecurities(db, { tradingDate: SETTLE_NEXT_DAY, now: NOW, market: "us" });
    expect(usRun.journalsPosted).toBeGreaterThanOrEqual(1);
    const secondUsRun = await settleDueSecurities(db, { tradingDate: SETTLE_NEXT_DAY, now: NOW, market: "us" });
    expect(secondUsRun.journalsPosted).toBe(0);
    const posAfter = await db
      .selectFrom("positions")
      .select(["qty_pending", "qty_available"])
      .where("account_id", "=", intlAccountId)
      .where("symbol", "=", US_SYMBOL)
      .executeTakeFirstOrThrow();
    expect(posAfter).toEqual({ qty_pending: 0, qty_available: US_SETTLE_QTY });
    expect(await reconcileAccount(db, intlAccountId)).toEqual([]);
  });
});
