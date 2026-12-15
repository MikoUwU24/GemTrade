import { randomUUID } from "node:crypto";

import type { OrderSide, OrderType, SessionPhase } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { basePolicy, derivativesPolicy, eligibleFromMs, orderRequestFingerprint, type RuleSet, type TradableInstrument } from "@gemtrade/trading-core";
import {
  insertOrder,
  loadFuturesContract,
  loadPriceLimits,
  loadTradableInstrument,
  lockAccount,
  lockFuturesPosition,
  postJournal,
  readBalances,
  readFuturesAccountState,
} from "@gemtrade/trading-store";
import type { Kysely, Transaction } from "kysely";

export const TEST_DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable";
// api DB tests FLUSHDB db 15 and CI runs every package's test:db in parallel, so the
// worker keeps its streams, groups and quotes in its own db.
export const TEST_VALKEY_DB = 14;
const sharedTestValkeyUrl = new URL(process.env["TEST_VALKEY_URL"] ?? "redis://localhost:6380/15");
sharedTestValkeyUrl.pathname = `/${TEST_VALKEY_DB}`;
export const TEST_VALKEY_URL = sharedTestValkeyUrl.toString();
const CLIENT_ID_SLICE = 12;

export const silentLog = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

async function postTestHoldJournal(
  trx: Transaction<DB>,
  input: {
    readonly accountId: string;
    readonly orderId: string;
    readonly symbol: string;
    readonly side: OrderSide;
    readonly quantity: number;
    readonly holdCash: number;
    readonly placedAt: Date;
    readonly tradingDate: string;
  },
): Promise<void> {
  const postings = basePolicy.holdPostings({
    accountId: input.accountId,
    symbol: input.symbol,
    side: input.side,
    quantity: input.quantity,
    holdCash: input.holdCash,
  });
  if (postings.length === 0) return;
  await postJournal(trx, {
    accountId: input.accountId,
    kind: "order_hold",
    refType: "order",
    refId: input.orderId,
    tradingDate: input.tradingDate,
    occurredAt: input.placedAt,
    idempotencyKey: `hold:${input.orderId}`,
    postings,
  });
}

async function persistTestOrder(
  db: Kysely<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly market: string;
    readonly side: OrderSide;
    readonly type: OrderType;
    readonly quantity: number;
    readonly limitPrice: number | null;
    readonly holdPrice: number | null;
    readonly marginPrice?: number | null;
    readonly holdCash: number;
    readonly origin?: "user" | "conditional";
    readonly placedAt: Date;
    readonly tradingDate: string;
  },
): Promise<string> {
  const orderId = randomUUID();
  await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    await insertOrder(trx, {
      id: orderId,
      account_id: input.accountId,
      client_order_id: `w-${orderId.slice(0, CLIENT_ID_SLICE)}`,
      symbol: input.symbol,
      market: input.market,
      side: input.side,
      type: input.type,
      qty: input.quantity,
      limit_price: input.limitPrice,
      hold_price: input.holdPrice,
      margin_price: input.marginPrice ?? null,
      held_cash_remaining: input.holdCash,
      request_fingerprint: orderRequestFingerprint({
        symbol: input.symbol, side: input.side, type: input.type, quantity: input.quantity, limitPrice: input.limitPrice,
      }),
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      placed_at: input.placedAt,
      eligible_from: new Date(eligibleFromMs({ placedAtMs: input.placedAt.getTime(), type: input.type })),
      trading_date: input.tradingDate,
    });
    if (input.market !== "DERIVATIVES") {
      await postTestHoldJournal(trx, { ...input, orderId });
    }
  });
  return orderId;
}

export async function placeTestFuturesOrder(
  db: Kysely<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly side: OrderSide;
    readonly type: OrderType;
    readonly quantity: number;
    readonly limitPrice: number | null;
    readonly placedAt: Date;
    readonly tradingDate: string;
    readonly rules: RuleSet;
    readonly phase?: SessionPhase;
    readonly origin?: "user" | "conditional";
  },
): Promise<string> {
  const instrument = (await loadTradableInstrument(db, input.symbol)) as TradableInstrument;
  const limits = (await loadPriceLimits(db, { instrument, tradingDate: input.tradingDate, rules: input.rules }))!;
  const contract = (await loadFuturesContract(db, input.symbol))!;
  const draft = { side: input.side, type: input.type, quantity: input.quantity, limitPrice: input.limitPrice };
  const marginPrice = await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    const [pos, accountState] = await Promise.all([
      lockFuturesPosition(trx, { accountId: input.accountId, symbol: input.symbol }),
      readFuturesAccountState(trx, { accountId: input.accountId, marks: new Map() }),
    ]);
    const check = derivativesPolicy.checkOrder({
      draft,
      instrument,
      phase: input.phase ?? "CONT",
      limits,
      rules: input.rules.futures,
      contract,
      account: accountState,
      netQuantity: pos.netQuantity,
    });
    if (!check.ok) throw new Error(`Test futures order rejected: ${check.code} ${check.detail}`);
    return check.marginPrice;
  });
  return persistTestOrder(db, {
    ...input,
    market: "DERIVATIVES",
    holdPrice: null,
    marginPrice,
    holdCash: 0,
  });
}

export async function placeTestOrder(
  db: Kysely<DB>,
  input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly side: OrderSide;
    readonly type: OrderType;
    readonly quantity: number;
    readonly limitPrice: number | null;
    readonly placedAt: Date;
    readonly tradingDate: string;
    readonly rules: RuleSet;
    readonly phase?: SessionPhase;
  },
): Promise<string> {
  const instrument = (await loadTradableInstrument(db, input.symbol)) as TradableInstrument;
  const limits = (await loadPriceLimits(db, { instrument, tradingDate: input.tradingDate, rules: input.rules }))!;
  const draft = { side: input.side, type: input.type, quantity: input.quantity, limitPrice: input.limitPrice };
  const balances = await db.transaction().execute(async (trx) => {
    await lockAccount(trx, input.accountId);
    return readBalances(trx, { accountId: input.accountId, symbol: input.symbol });
  });
  const check = basePolicy.checkOrder({ draft, instrument, phase: input.phase ?? "CONT", limits, rules: input.rules, balances });
  if (!check.ok) throw new Error(`Test order rejected: ${check.code} ${check.detail}`);
  return persistTestOrder(db, {
    ...input,
    market: instrument.exchange,
    holdPrice: check.holdPrice,
    holdCash: check.holdCash,
  });
}

const POLL_INTERVAL_MS = 25;
const POLL_TIMEOUT_MS = 10_000;

/** Polls `check` until it returns true; fixed sleeps race the worker on slower CI runners. */
export async function waitUntil(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${POLL_TIMEOUT_MS} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** Pub/sub drops messages published before SUBSCRIBE completes, so wait for the worker's subscription. */
export async function waitForSubscriber(
  redis: { pubsub: (subcommand: "NUMSUB", channel: string) => Promise<unknown> },
  channel: string,
): Promise<void> {
  await waitUntil(async () => {
    const reply = (await redis.pubsub("NUMSUB", channel)) as [string, number];
    return Number(reply[1]) > 0;
  }, `a subscriber on ${channel}`);
}
