import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { marketRulesSeedSchema } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import { buildRuleSet, type RuleSet, SYSTEM_ACCOUNT_ID } from "@gemtrade/trading-core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyCorporateActions, entitledHoldings } from "./corporate-actions.js";
import {
  ensurePersonalAccounts,
  listPendingLots,
  lockAccount,
  postJournal,
  reconcileAccount,
  resetAccount,
  settleAccount,
} from "./index.js";
import {
  createTestInstrument,
  createVerifiedTestUser,
  deleteTestInstruments,
  deleteTestUsers,
  TEST_DATABASE_URL,
} from "./test-support.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = resolve(HERE, "../../contracts/market-rules/seed.json");
const seed = marketRulesSeedSchema.parse(JSON.parse(readFileSync(SEED_PATH, "utf8")));

const DOMAIN = "ts-ca.example";
const PREFIX = "S6C";
const SYM_A = `${PREFIX}A`;
const SYM_B = `${PREFIX}B`;
const EX_DATE = "2030-01-09";
const PAY_DATE = "2030-01-11";
const NOW = new Date("2030-01-09T03:00:00.000Z");
const INITIAL_CASH = 1_000_000_000;
const CASH_PER_SHARE = 1_000;
const QTY_100 = 100;
const QTY_200 = 200;
const QTY_1050 = 1050;
const AVG_COST_D = 44_567;
const EXPECTED_AVG_COST_D = 38_770;
const EXPECTED_STOCK_DIV = 157;
const EXPECTED_PAY_A = 100_000;
const EXPECTED_PAY_C = 200_000;
const RATIO_NUM = 15;
const RATIO_DEN = 100;
const CASH_DIVIDEND = "cash_dividend";
const MANUAL_SRC = "manual";
const SEC_AVAIL = "sec.available";

const db = createDb(TEST_DATABASE_URL);

const rules = async (tradingDate: string): Promise<RuleSet> => buildRuleSet(seed, tradingDate);

async function seedHoldings(
  accountId: string,
  symbol: string,
  input: { readonly bucket: "sec.available" | "sec.pending"; readonly qty: number; readonly tradingDate: string; readonly availableOn: string | null },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, accountId);
    await postJournal(trx, {
      accountId,
      kind: "order_fill",
      refType: "account",
      refId: accountId,
      tradingDate: input.tradingDate,
      occurredAt: NOW,
      idempotencyKey: `seed-${accountId}-${symbol}-${input.tradingDate}-${String(input.qty)}`,
      postings: [
        { accountId, bucket: input.bucket, unit: symbol, amount: input.qty, availableOn: input.availableOn },
        { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.market", unit: symbol, amount: -input.qty, availableOn: null },
      ],
    });
  });
}

async function cashDelta(accountId: string): Promise<number> {
  const row = await db
    .selectFrom("cash_balances")
    .select("available")
    .where("account_id", "=", accountId)
    .executeTakeFirstOrThrow();
  return row.available - INITIAL_CASH;
}

beforeAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  for (const symbol of [SYM_A, SYM_B, `${PREFIX}C`, `${PREFIX}D`, `${PREFIX}E`, `${PREFIX}F`, `${PREFIX}G`]) {
    await createTestInstrument(db, { symbol, exchange: "HOSE", kind: "stock" });
  }
});

afterAll(async () => {
  await deleteTestUsers(db, DOMAIN);
  await deleteTestInstruments(db, PREFIX);
  await closeDb(db);
});

const DATE_JAN_02 = "2030-01-02";

describe("VN corporate action market isolation", () => {
  it("applies a VN dividend once while leaving a confirmed US split and manual US dividend unclaimed", async () => {
    const usStock = `${PREFIX}EQ.US`;
    const vnStock = `${PREFIX}VN`;
    try {
      await createTestInstrument(db, { symbol: vnStock, exchange: "HOSE", kind: "stock" });
      await db.insertInto("instruments").values({
        symbol: usStock, exchange: "NASDAQ", kind: "stock", price_scale: 2, market: "us", currency: "USD",
      }).execute();
      const userId = await createVerifiedTestUser(db, `mixed-events@${DOMAIN}`);
      const accountId = (await ensurePersonalAccounts(db, { userId, now: NOW })).base.id;
      await seedHoldings(accountId, vnStock, { bucket: SEC_AVAIL, qty: QTY_100, tradingDate: DATE_JAN_02, availableOn: null });
      await db.insertInto("corporate_actions").values([
        { symbol: vnStock, kind: CASH_DIVIDEND, ex_date: EX_DATE, payment_date: EX_DATE, cash_per_share: CASH_PER_SHARE, status: "confirmed", source: "dnse" },
        { symbol: usStock, kind: CASH_DIVIDEND, ex_date: EX_DATE, payment_date: EX_DATE, cash_per_share: 27, status: MANUAL_SRC, source: MANUAL_SRC },
        { symbol: usStock, kind: "split", ex_date: EX_DATE, ratio_numerator: 4, ratio_denominator: 1, status: "confirmed", source: "yahoo" },
      ]).execute();
      await applyCorporateActions(db, { tradingDate: EX_DATE, now: NOW, rules });
      await applyCorporateActions(db, { tradingDate: EX_DATE, now: NOW, rules });
      expect(await cashDelta(accountId)).toBe(EXPECTED_PAY_A);
      const usActions = await db.selectFrom("corporate_actions").select(["kind", "applied_at"])
        .where("symbol", "=", usStock).orderBy("kind").execute();
      expect(usActions).toEqual([{ kind: CASH_DIVIDEND, applied_at: null }, { kind: "split", applied_at: null }]);
    } finally {
      await db.deleteFrom("corporate_actions").where("symbol", "in", [usStock, vnStock]).execute();
    }
  });
});

describe("corporate-actions entitlement & cash dividend", () => {
  it("entitlement is as of the session before the ex-date and pays on payment date once (Review Focus 1, BR-47)", async () => {
    const [uA, uB, uC] = await Promise.all([
      createVerifiedTestUser(db, `a@${DOMAIN}`),
      createVerifiedTestUser(db, `b@${DOMAIN}`),
      createVerifiedTestUser(db, `c@${DOMAIN}`),
    ]);
    const [a, b, c] = await Promise.all([
      ensurePersonalAccounts(db, { userId: uA, now: NOW }).then((r) => r.base.id),
      ensurePersonalAccounts(db, { userId: uB, now: NOW }).then((r) => r.base.id),
      ensurePersonalAccounts(db, { userId: uC, now: NOW }).then((r) => r.base.id),
    ]);
    await seedHoldings(a, SYM_A, { bucket: "sec.pending", qty: QTY_100, tradingDate: "2030-01-07", availableOn: EX_DATE });
    await seedHoldings(b, SYM_A, { bucket: "sec.pending", qty: QTY_100, tradingDate: EX_DATE, availableOn: PAY_DATE });
    await seedHoldings(c, SYM_A, { bucket: SEC_AVAIL, qty: QTY_200, tradingDate: DATE_JAN_02, availableOn: null });
    await seedHoldings(c, SYM_A, { bucket: SEC_AVAIL, qty: -QTY_200, tradingDate: EX_DATE, availableOn: null });

    const holdings = await entitledHoldings(db, { symbol: SYM_A, exDate: EX_DATE });
    expect([...holdings].sort((first, second) => first.accountId.localeCompare(second.accountId))).toEqual(
      [{ accountId: a, quantity: QTY_100 }, { accountId: c, quantity: QTY_200 }].sort((first, second) =>
        first.accountId.localeCompare(second.accountId),
      ),
    );

    await db
      .insertInto("corporate_actions")
      .values({ symbol: SYM_A, kind: CASH_DIVIDEND, ex_date: EX_DATE, payment_date: PAY_DATE, cash_per_share: CASH_PER_SHARE, source: MANUAL_SRC, status: MANUAL_SRC })
      .execute();

    expect(await applyCorporateActions(db, { tradingDate: "2030-01-10", now: NOW, rules })).toEqual({ actionsApplied: 0, actionsWaiting: 1, journalsPosted: 0 });
    expect(await applyCorporateActions(db, { tradingDate: PAY_DATE, now: NOW, rules })).toEqual({ actionsApplied: 1, actionsWaiting: 0, journalsPosted: 2 });
    expect(await cashDelta(a)).toBe(EXPECTED_PAY_A);
    expect(await cashDelta(c)).toBe(EXPECTED_PAY_C);
    expect(await cashDelta(b)).toBe(0);
    expect(await applyCorporateActions(db, { tradingDate: PAY_DATE, now: NOW, rules })).toMatchObject({ journalsPosted: 0 });
    for (const id of [a, b, c]) expect(await reconcileAccount(db, id)).toEqual([]);
  });

  it("without payment_date pays on ex-date + 15 trading days and skips closed accounts", async () => {
    await db.deleteFrom("corporate_actions").where("symbol", "=", SYM_A).execute();
    const uClosed = await createVerifiedTestUser(db, `closed@${DOMAIN}`);
    const closedAccountId = (await ensurePersonalAccounts(db, { userId: uClosed, now: NOW })).base.id;
    await seedHoldings(closedAccountId, SYM_A, { bucket: SEC_AVAIL, qty: QTY_100, tradingDate: "2030-01-02", availableOn: null });
    await resetAccount(db, { accountId: closedAccountId, now: NOW, wallNow: NOW });

    await db
      .insertInto("corporate_actions")
      .values({ symbol: SYM_A, kind: CASH_DIVIDEND, ex_date: EX_DATE, payment_date: null, cash_per_share: CASH_PER_SHARE, source: MANUAL_SRC, status: MANUAL_SRC })
      .execute();
    expect(await applyCorporateActions(db, { tradingDate: "2030-01-29", now: NOW, rules })).toMatchObject({ actionsApplied: 0, journalsPosted: 0 });
    expect(await applyCorporateActions(db, { tradingDate: "2030-01-30", now: NOW, rules })).toMatchObject({ actionsApplied: 1 });
    expect(await cashDelta(closedAccountId)).toBe(0);
  });
});

describe("corporate-actions partial re-run", () => {
  it("a re-run after a partial run credits only missing accounts (Review Focus 2)", async () => {
    await db.deleteFrom("corporate_actions").where("symbol", "=", SYM_A).execute();
    const [uD, uE] = await Promise.all([
      createVerifiedTestUser(db, `partial@${DOMAIN}`),
      createVerifiedTestUser(db, `partial2@${DOMAIN}`),
    ]);
    const [accountD, accountE] = await Promise.all([
      ensurePersonalAccounts(db, { userId: uD, now: NOW }).then((r) => r.base.id),
      ensurePersonalAccounts(db, { userId: uE, now: NOW }).then((r) => r.base.id),
    ]);
    await seedHoldings(accountD, SYM_A, { bucket: SEC_AVAIL, qty: QTY_100, tradingDate: DATE_JAN_02, availableOn: null });
    await seedHoldings(accountE, SYM_A, { bucket: SEC_AVAIL, qty: QTY_100, tradingDate: DATE_JAN_02, availableOn: null });
    const inserted = await db
      .insertInto("corporate_actions")
      .values({ symbol: SYM_A, kind: CASH_DIVIDEND, ex_date: "2030-01-03", payment_date: "2030-01-04", cash_per_share: CASH_PER_SHARE, source: MANUAL_SRC, status: MANUAL_SRC })
      .returning("id")
      .executeTakeFirstOrThrow();

    await db.transaction().execute(async (trx) => {
      await lockAccount(trx, accountD);
      await postJournal(trx, {
        accountId: accountD,
        kind: "corporate_action",
        refType: "corporate_action",
        refId: String(inserted.id),
        tradingDate: "2030-01-04",
        occurredAt: NOW,
        idempotencyKey: `ca:${String(inserted.id)}:${accountD}`,
        postings: [
          { accountId: SYSTEM_ACCOUNT_ID, bucket: "sys.corporate", unit: "VND", amount: -EXPECTED_PAY_A, availableOn: null },
          { accountId: accountD, bucket: "cash.available", unit: "VND", amount: EXPECTED_PAY_A, availableOn: null },
        ],
      });
    });

    const res = await applyCorporateActions(db, { tradingDate: "2030-01-04", now: NOW, rules });
    expect(res.actionsApplied).toBe(1);
    expect(await cashDelta(accountD)).toBe(EXPECTED_PAY_A);
    expect(await cashDelta(accountE)).toBe(EXPECTED_PAY_A);
    const updated = await db
      .selectFrom("corporate_actions")
      .select("applied_at")
      .where("id", "=", inserted.id)
      .executeTakeFirstOrThrow();
    expect(updated.applied_at).not.toBeNull();
  });
});

describe("corporate-actions status gating & stock dividend", () => {
  it("applies confirmed, manual and primary single_source rows; never conflict or non-primary", async () => {
    await db.deleteFrom("corporate_actions").where("symbol", "like", `${PREFIX}%`).execute();
    const rows = [
      { symbol: `${PREFIX}C`, source: "dnse", status: "confirmed" },
      { symbol: `${PREFIX}D`, source: MANUAL_SRC, status: MANUAL_SRC },
      { symbol: `${PREFIX}E`, source: "vnstock", status: "single_source" },
      { symbol: `${PREFIX}F`, source: "dnse", status: "single_source" },
      { symbol: `${PREFIX}G`, source: "vnstock", status: "conflict" },
    ];
    for (const row of rows) {
      await db
        .insertInto("corporate_actions")
        .values({ symbol: row.symbol, kind: CASH_DIVIDEND, ex_date: EX_DATE, payment_date: EX_DATE, cash_per_share: CASH_PER_SHARE, source: row.source, status: row.status })
        .execute();
    }
    expect(await applyCorporateActions(db, { tradingDate: EX_DATE, now: NOW, rules })).toMatchObject({
      actionsApplied: 3,
      actionsWaiting: 2,
    });
  });

  it("stock dividend 15:100 credits 157 pending until 2030-02-06 and re-bases avg cost to 38,770 (BR-48)", async () => {
    await db.deleteFrom("corporate_actions").where("symbol", "like", `${PREFIX}%`).execute();
    const uS = await createVerifiedTestUser(db, `stockdiv@${DOMAIN}`);
    const accountS = (await ensurePersonalAccounts(db, { userId: uS, now: NOW })).base.id;
    await seedHoldings(accountS, SYM_B, { bucket: SEC_AVAIL, qty: QTY_1050, tradingDate: "2030-01-02", availableOn: null });
    await sql`UPDATE positions SET avg_cost = ${AVG_COST_D} WHERE account_id = ${accountS} AND symbol = ${SYM_B}`.execute(db);

    await db
      .insertInto("corporate_actions")
      .values({ symbol: SYM_B, kind: "stock_dividend", ex_date: EX_DATE, ratio_numerator: RATIO_NUM, ratio_denominator: RATIO_DEN, source: MANUAL_SRC, status: MANUAL_SRC })
      .execute();

    await applyCorporateActions(db, { tradingDate: EX_DATE, now: NOW, rules });
    const pos = await db
      .selectFrom("positions")
      .select(["qty_available", "qty_pending", "avg_cost"])
      .where("account_id", "=", accountS)
      .where("symbol", "=", SYM_B)
      .executeTakeFirstOrThrow();
    expect(pos).toEqual({ qty_available: QTY_1050, qty_pending: EXPECTED_STOCK_DIV, avg_cost: EXPECTED_AVG_COST_D });
    expect(await listPendingLots(db, accountS)).toEqual([
      { symbol: SYM_B, availableOn: "2030-02-06", quantity: EXPECTED_STOCK_DIV },
    ]);
    expect(await settleAccount(db, { accountId: accountS, tradingDate: "2030-02-05", now: NOW })).toBe(false);
    expect(await settleAccount(db, { accountId: accountS, tradingDate: "2030-02-06", now: NOW })).toBe(true);
  });
});
