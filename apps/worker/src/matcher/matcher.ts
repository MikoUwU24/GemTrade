import {
  sysMessageSchema,
  TRADE_ORDERS_CHANNEL,
  tradeOrderEventSchema,
} from "@gemtrade/contracts";
import { type BarInput, ReplayMarketClock, tradingDateOf } from "@gemtrade/trading-core";
import { listOpenOrderIds, listUnfilledMarketOrderIds } from "@gemtrade/trading-store";
import type { Redis } from "ioredis";

import { parseJsonMessage } from "../safe-json.js";
import { SETTLEMENT_CHECK_INTERVAL_MS, SettlementTrigger } from "../settlement.js";
import { startSettlementTimer } from "../settlement-timer.js";
import { applyBarFill, type MatcherDeps } from "./apply-bar-fill.js";
import {
  type BarEntry,
  BARS_STREAM,
  type BarStreamOptions,
  ensureBarGroup,
  MATCHER_GROUP,
  readBarBatch,
} from "./bar-stream.js";
import { EXPIRY_GRACE_MS, expireOpenOrders, expireStaleOrders } from "./expiry.js";
import { fillMarketOrderNow } from "./market-order.js";
import { OrderFailureTracker } from "./order-failures.js";
import { isRetryableMatcherError } from "./retryable.js";

const SYS_SESSION_CHANNEL = "sys:session";
const DEFAULT_BLOCK_MS = 1000;
const DEFAULT_COUNT = 200;
const ERROR_BACKOFF_MS = 1000;

export interface MatcherRuntime extends MatcherDeps {
  readonly subscriber: Redis;
  readonly marketClockMode: "live" | "replay";
  readonly stream?: string;
  readonly group?: string;
  readonly consumer?: string;
  readonly blockMs?: number;
  readonly graceMs?: number;
  readonly acknowledge?: (ids: readonly string[]) => Promise<void>;
  readonly channels: {
    readonly tradeOrders: string;
    readonly sysSession?: string;
  };
}

interface LoopContext {
  readonly runtime: MatcherRuntime;
  readonly settlement: SettlementTrigger;
  readonly streamOptions: BarStreamOptions;
  readonly ack: (ids: readonly string[]) => Promise<void>;
  readonly orderFailures: OrderFailureTracker;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fillOrderOnBar(context: LoopContext, input: { readonly orderId: string; readonly bar: BarInput }): Promise<void> {
  if (context.orderFailures.isQuarantined(input.orderId)) return;
  try {
    await applyBarFill(context.runtime, input);
  } catch (error) {
    if (isRetryableMatcherError(error)) throw error;
    context.orderFailures.recordFailure({ orderId: input.orderId, barStartMs: input.bar.startMs, error });
  }
}

async function processBarEntry(context: LoopContext, entry: BarEntry): Promise<void> {
  const { bar } = entry;
  if (bar === null) return;
  await context.settlement.onMarketTime(new Date(bar.startMs));
  const tradingDate = tradingDateOf(new Date(bar.startMs));
  const orderIds = await listOpenOrderIds(context.runtime.db, { symbol: entry.symbol, tradingDate });
  for (const orderId of orderIds) {
    await fillOrderOnBar(context, { orderId, bar });
  }
}

/**
 * Acks each entry as soon as it is processed, so a retryable error (lock
 * timeout, lost connection) re-reads only the entries not yet done; fills are
 * idempotent per (order, bar), so a re-read entry never fills twice.
 */
async function processBarEntries(context: LoopContext, entries: readonly BarEntry[]): Promise<void> {
  for (const entry of entries) {
    await processBarEntry(context, entry);
    await context.ack([entry.id]);
  }
}

async function drainStream(context: LoopContext): Promise<void> {
  const nonBlocking = { ...context.streamOptions, blockMs: 0 };
  while (true) {
    const pending = await readBarBatch(context.runtime.redis, { options: nonBlocking, pending: true, log: context.runtime.log });
    if (pending.length > 0) {
      await processBarEntries(context, pending);
      continue;
    }
    const fresh = await readBarBatch(context.runtime.redis, { options: nonBlocking, pending: false, log: context.runtime.log });
    if (fresh.length === 0) break;
    await processBarEntries(context, fresh);
  }
}

function attachSubscriptions(
  context: LoopContext,
  replayClock: ReplayMarketClock | null,
  enqueue: (task: () => Promise<void>) => void,
): void {
  const { runtime, settlement } = context;
  const sysSessionChannel = runtime.channels.sysSession ?? SYS_SESSION_CHANNEL;
  const graceMs = runtime.graceMs ?? EXPIRY_GRACE_MS;

  runtime.subscriber.on("message", (channel: string, raw: string) => {
    if (channel === runtime.channels.tradeOrders) {
      const event = parseJsonMessage(tradeOrderEventSchema, raw);
      if (event === null) {
        runtime.log.warn({ channel }, "malformed trade:orders message skipped");
        return;
      }
      enqueue(async () => { await fillMarketOrderNow(runtime, event.orderId); });
      return;
    }
    if (channel !== sysSessionChannel) return;
    const message = parseJsonMessage(sysMessageSchema, raw);
    if (message === null) {
      runtime.log.warn({ channel }, "malformed sys:session message skipped");
      return;
    }
    if (replayClock !== null) {
      replayClock.advanceTo(message.ts);
      enqueue(() => settlement.onMarketTime(replayClock.now()));
    }
    if (message.kind === "session" && message.phase === "CLOSED") {
      enqueue(async () => {
        if (graceMs > 0) await sleep(graceMs);
        await drainStream(context);
        await expireOpenOrders(runtime, {
          market: message.market,
          throughTradingDate: tradingDateOf(new Date(message.ts)),
        });
      });
    }
  });
}

async function runStartup(runtime: MatcherRuntime, settlement: SettlementTrigger): Promise<void> {
  const today = tradingDateOf(runtime.now());
  if (runtime.marketClockMode === "live") {
    await settlement.onMarketTime(runtime.now());
    await expireStaleOrders(runtime, today);
  }
  for (const orderId of await listUnfilledMarketOrderIds(runtime.db, today)) {
    await fillMarketOrderNow(runtime, orderId);
  }
}

async function runStreamLoop(context: LoopContext, signal: AbortSignal): Promise<void> {
  let readPending = true;
  while (!signal.aborted) {
    try {
      const entries = await readBarBatch(context.runtime.redis, {
        options: context.streamOptions,
        pending: readPending,
        log: context.runtime.log,
      });
      if (readPending && entries.length === 0) {
        readPending = false;
        continue;
      }
      await processBarEntries(context, entries);
    } catch (error) {
      if (signal.aborted) break;
      context.runtime.log.error({ err: error }, "matcher stream loop error; retrying pending");
      readPending = true;
      await sleep(ERROR_BACKOFF_MS);
    }
  }
}

export async function runMatcher(runtime: MatcherRuntime, signal: AbortSignal): Promise<void> {
  const streamOptions: BarStreamOptions = {
    stream: runtime.stream ?? BARS_STREAM,
    group: runtime.group ?? MATCHER_GROUP,
    consumer: runtime.consumer ?? "matcher-1",
    blockMs: runtime.blockMs ?? DEFAULT_BLOCK_MS,
    count: DEFAULT_COUNT,
  };
  const ack =
    runtime.acknowledge ??
    (async (ids: readonly string[]) => {
      await runtime.redis.xack(streamOptions.stream, streamOptions.group, ...ids);
    });
  const replayClock = runtime.marketClockMode === "replay" ? new ReplayMarketClock() : null;
  const effectiveDeps: MatcherRuntime =
    replayClock === null ? runtime : { ...runtime, now: () => replayClock.now() };
  const settlement = new SettlementTrigger({ db: runtime.db, log: runtime.log });
  const context: LoopContext = {
    runtime: effectiveDeps,
    settlement,
    streamOptions,
    ack,
    orderFailures: new OrderFailureTracker(runtime.log),
  };

  await ensureBarGroup(runtime.redis, streamOptions);
  let tail = Promise.resolve();
  const enqueue = (task: () => Promise<void>) => {
    tail = tail.then(task).catch((error: unknown) => {
      runtime.log.error({ err: error }, "matcher subscriber task failed");
    });
  };
  attachSubscriptions(context, replayClock, enqueue);
  await runtime.subscriber.subscribe(
    runtime.channels.tradeOrders,
    runtime.channels.sysSession ?? SYS_SESSION_CHANNEL,
  );
  await runStartup(effectiveDeps, settlement);

  const settleTimer =
    runtime.marketClockMode === "live"
      ? startSettlementTimer({
          settlement, now: effectiveDeps.now, log: runtime.log, intervalMs: SETTLEMENT_CHECK_INTERVAL_MS,
        })
      : null;

  try {
    await runStreamLoop(context, signal);
    await tail;
  } finally {
    if (settleTimer !== null) clearInterval(settleTimer);
  }
}

export { TRADE_ORDERS_CHANNEL };
