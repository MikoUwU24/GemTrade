import { FX_EXPIRY_MINUTES, FX_SPREAD_BPS, type WalletCurrency } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { applyFx, fxQuote, type FxRates } from "@gemtrade/trading-core";
import {
  fillFxOrderInTx,
  formatFxRate,
  type FxOrderRow,
  releaseFxOrderInTx,
} from "@gemtrade/trading-store";
import { type Kysely, sql, type Transaction } from "kysely";

import type { WorkerLogger } from "../publish.js";

export const DEFAULT_FX_POLL_MS = 60_000;

const DEFAULT_BATCH_SIZE = 100;
const MS_PER_MINUTE = 60_000;
const FX_EXPIRY_MS = FX_EXPIRY_MINUTES * MS_PER_MINUTE;
const DUMMY_RATE = "1";

type FxPair = keyof FxRates;
type SettledStatus = "filled" | "expired";
type OrderOutcome =
  | { readonly kind: SettledStatus; readonly userId: string | null }
  | { readonly kind: "pending" | "skipped" };

const PAIR_FOR_CURRENCY: Readonly<Record<Exclude<WalletCurrency, "USD">, FxPair>> = {
  EUR: "EURUSD",
  GBP: "GBPUSD",
  JPY: "USDJPY",
};

/** A filled or expired FX order, reported after its transaction commits. */
export interface FxOrderSettled {
  readonly userId: string | null;
  readonly orderId: string;
  readonly status: SettledStatus;
}

export interface FxLoopDeps {
  readonly db: Kysely<DB>;
  readonly now: () => Date;
  readonly log: WorkerLogger;
  /** Realtime fan-out (`fx_order_changed` on `user:{id}`); called only after the commit. */
  readonly publish: (event: FxOrderSettled) => Promise<void>;
}

export interface FxLoopOptions {
  readonly pollMs?: number;
  readonly batchSize?: number;
  readonly signal: AbortSignal;
}

export interface FxBatchSummary {
  readonly filled: number;
  readonly expired: number;
  readonly pending: number;
}

interface ClaimedFxOrderRow extends FxOrderRow {
  readonly account_status: string;
  readonly user_id: string | null;
}

interface EligibleRateMatch {
  readonly rates: FxRates;
  readonly filledAt: Date;
}

function requiredPairs(from: WalletCurrency, to: WalletCurrency): readonly FxPair[] {
  const pairs: FxPair[] = [];
  if (from !== "USD") pairs.push(PAIR_FOR_CURRENCY[from]);
  if (to !== "USD") pairs.push(PAIR_FOR_CURRENCY[to]);
  return pairs;
}

async function claimPendingOrder(
  trx: Transaction<DB>,
  orderId: string,
): Promise<ClaimedFxOrderRow | undefined> {
  // Lock both paper_accounts and fx_orders in a single SKIP LOCKED query to avoid AB-BA deadlocks and double-fills.
  const result = await sql<ClaimedFxOrderRow>`
    SELECT
      f.id,
      f.account_id,
      f.client_order_id,
      f.from_currency,
      f.to_currency,
      f.amount_from,
      f.status,
      f.placed_at,
      f.filled_at,
      f.rate,
      f.amount_to,
      a.status AS account_status,
      a.user_id
    FROM fx_orders f
    JOIN paper_accounts a ON a.id = f.account_id
    WHERE f.id = ${orderId}
      AND f.status = 'pending'
    FOR UPDATE OF a, f SKIP LOCKED
  `.execute(trx);
  return result.rows[0];
}

async function loadEligibleRates(
  trx: Transaction<DB>,
  input: { readonly pairs: readonly FxPair[]; readonly placedAt: Date; readonly maxTs: Date },
): Promise<EligibleRateMatch | null> {
  const resolved = new Map<FxPair, string>();
  let latestTsMs = 0;

  for (const pair of input.pairs) {
    const row = await trx
      .selectFrom("fx_rates")
      .select(["ts", "rate"])
      .where("pair", "=", pair)
      .where("ts", ">=", input.placedAt)
      .where("ts", "<=", input.maxTs)
      .orderBy("ts", "asc")
      .limit(1)
      .executeTakeFirst();
    if (row === undefined) return null;
    resolved.set(pair, row.rate);
    const tsMs = row.ts.getTime();
    if (tsMs > latestTsMs) latestTsMs = tsMs;
  }

  return {
    rates: {
      EURUSD: resolved.get("EURUSD") ?? DUMMY_RATE,
      GBPUSD: resolved.get("GBPUSD") ?? DUMMY_RATE,
      USDJPY: resolved.get("USDJPY") ?? DUMMY_RATE,
    },
    filledAt: new Date(latestTsMs),
  };
}

async function settleMatchedOrder(
  trx: Transaction<DB>,
  input: {
    readonly order: ClaimedFxOrderRow;
    readonly match: EligibleRateMatch;
    readonly now: Date;
    readonly log: WorkerLogger;
  },
): Promise<SettledStatus> {
  const from = input.order.from_currency as WalletCurrency;
  const to = input.order.to_currency as WalletCurrency;
  const quote = fxQuote(from, to, input.match.rates);
  const amountTo = applyFx({
    amountFromMinor: input.order.amount_from,
    from,
    to,
    rate: quote,
    spreadBps: FX_SPREAD_BPS,
  });

  if (amountTo <= 0) {
    input.log.warn(
      { orderId: input.order.id, accountId: input.order.account_id, from, to, amountFrom: input.order.amount_from },
      "expiring FX order because converted amount rounds to zero",
    );
    await releaseFxOrderInTx(trx, { order: input.order, status: "expired", now: input.now });
    return "expired";
  }

  const formattedRate = formatFxRate(quote, FX_SPREAD_BPS);
  await fillFxOrderInTx(trx, {
    order: input.order,
    rate: formattedRate,
    amountTo,
    filledAt: input.match.filledAt,
  });
  return "filled";
}

async function processSingleOrder(
  deps: FxLoopDeps,
  orderId: string,
  now: Date,
): Promise<OrderOutcome> {
  return deps.db.transaction().execute(async (trx) => {
    const claimed = await claimPendingOrder(trx, orderId);
    if (claimed === undefined) return { kind: "skipped" };
    if (claimed.account_status !== "active") {
      deps.log.warn(
        { orderId: claimed.id, accountId: claimed.account_id, accountStatus: claimed.account_status },
        "skipping pending FX order for non-active account",
      );
      return { kind: "pending" };
    }

    const expiresAt = new Date(claimed.placed_at.getTime() + FX_EXPIRY_MS);
    const maxTs = now.getTime() < expiresAt.getTime() ? now : expiresAt;
    const pairs = requiredPairs(
      claimed.from_currency as WalletCurrency,
      claimed.to_currency as WalletCurrency,
    );
    const match = await loadEligibleRates(trx, { pairs, placedAt: claimed.placed_at, maxTs });

    if (match === null) {
      if (now.getTime() >= expiresAt.getTime()) {
        await releaseFxOrderInTx(trx, { order: claimed, status: "expired", now });
        return { kind: "expired", userId: claimed.user_id };
      }
      return { kind: "pending" };
    }

    const status = await settleMatchedOrder(trx, { order: claimed, match, now, log: deps.log });
    return { kind: status, userId: claimed.user_id };
  });
}

async function fetchCandidatePage(
  db: Kysely<DB>,
  input: { readonly batchSize: number; readonly cursor: { readonly placedAt: Date; readonly id: string } | null },
): Promise<readonly { readonly id: string; readonly placed_at: Date }[]> {
  let query = db
    .selectFrom("fx_orders")
    .select(["id", "placed_at"])
    .where("status", "=", "pending");

  if (input.cursor !== null) {
    const { placedAt, id } = input.cursor;
    query = query.where((eb) =>
      eb.or([
        eb("placed_at", ">", placedAt),
        eb.and([eb("placed_at", "=", placedAt), eb("id", ">", id)]),
      ]),
    );
  }

  return query
    .orderBy("placed_at", "asc")
    .orderBy("id", "asc")
    .limit(input.batchSize)
    .execute();
}

/** Evaluates all currently pending FX orders once against rates at or after placed_at, filling or expiring at 60 min. */
export async function processPendingFxOrders(
  deps: FxLoopDeps,
  options?: { readonly batchSize?: number },
): Promise<FxBatchSummary> {
  const batchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;
  const now = deps.now();
  let filled = 0;
  let expired = 0;
  let pending = 0;
  let cursor: { readonly placedAt: Date; readonly id: string } | null = null;

  for (;;) {
    const page = await fetchCandidatePage(deps.db, { batchSize, cursor });
    for (const candidate of page) {
      try {
        const outcome = await processSingleOrder(deps, candidate.id, now);
        if (outcome.kind === "filled") filled += 1;
        else if (outcome.kind === "expired") expired += 1;
        else if (outcome.kind === "pending") pending += 1;
        if (outcome.kind === "filled" || outcome.kind === "expired") {
          await deps.publish({ userId: outcome.userId, orderId: candidate.id, status: outcome.kind });
        }
      } catch (error) {
        deps.log.error({ err: error, orderId: candidate.id }, "failed to process pending FX order");
      }
    }
    if (page.length < batchSize) break;
    const last = page[page.length - 1]!;
    cursor = { placedAt: last.placed_at, id: last.id };
  }

  return { filled, expired, pending };
}

function sleepUntilAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Runs the FX execution loop every `pollMs` (default 60 s) until AbortSignal fires. */
export async function startFxLoop(deps: FxLoopDeps, options: FxLoopOptions): Promise<void> {
  const pollMs = options.pollMs ?? DEFAULT_FX_POLL_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  while (!options.signal.aborted) {
    try {
      const summary = await processPendingFxOrders(deps, { batchSize });
      if (summary.filled > 0 || summary.expired > 0) {
        deps.log.info(summary, "fx execution loop tick completed");
      }
    } catch (error) {
      deps.log.error({ err: error }, "fx execution loop tick failed");
    }
    await sleepUntilAbort(pollMs, options.signal);
  }
}
