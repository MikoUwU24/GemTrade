import {
  sysMessageSchema,
  tradeOrderEventSchema,
  type SessionEvent,
} from "@gemtrade/contracts";
import { type BarInput, ReplayMarketClock, tradingDateOf } from "@gemtrade/trading-core";
import { listOpenOrderIds, listUnfilledMarketOrderIds, loadTradableInstrument } from "@gemtrade/trading-store";
import type { Redis } from "ioredis";

import { FuturesMarkBook } from "../risk/futures-mark-book.js";
import { readDerivativesPhase, runRiskCheck } from "../risk/risk-check.js";
import { parseJsonMessage } from "../safe-json.js";
import { SETTLEMENT_CHECK_INTERVAL_MS, SettlementTrigger } from "../settlement.js";
import { startSettlementTimer } from "../settlement-timer.js";
import { applyBarFill } from "./apply-bar-fill.js";
import { triggerConditionalsOnBar } from "./conditional-trigger.js";
import type { MatcherDeps } from "./matcher-deps.js";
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
import { isContinuousBar, PhaseTimeline, seedPhaseTimeline } from "./phase-timeline.js";
import { isRetryableMatcherError } from "./retryable.js";

const SYS_SESSION_CHANNEL = "sys:session";
const DEFAULT_BLOCK_MS = 1000;
const DEFAULT_COUNT = 200;
const ERROR_BACKOFF_MS = 1000;
const ONE_MINUTE_MS = 60_000;
/** The 09:15 auction bar closes one minute after the CONT event; then the processor's flush grace. */
const AUCTION_SETTLE_MS = ONE_MINUTE_MS + EXPIRY_GRACE_MS;
const BASE_MARKETS = ["HOSE", "HNX", "UPCOM"] as const;

export interface MatcherRuntime extends MatcherDeps {
  readonly subscriber: Redis;
  readonly marketClockMode: "live" | "replay";
  readonly marks?: FuturesMarkBook;
  readonly stream?: string;
  readonly group?: string;
  readonly consumer?: string;
  readonly blockMs?: number;
  readonly graceMs?: number;
  readonly auctionSettleMs?: number;
  readonly acknowledge?: (ids: readonly string[]) => Promise<void>;
  readonly channels: {
    readonly tradeOrders: string;
    readonly sysSession?: string;
  };
}

interface LoopContext {
  readonly runtime: MatcherRuntime;
  readonly marks: FuturesMarkBook;
  readonly settlement: SettlementTrigger;
  readonly streamOptions: BarStreamOptions;
  readonly ack: (ids: readonly string[]) => Promise<void>;
  readonly orderFailures: OrderFailureTracker;
  readonly timeline: PhaseTimeline;
  /** `${market}:${tradingDate}` already warned about an unknown phase (one warning per market and day). */
  readonly unknownPhaseWarned: Set<string>;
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

/** Fail-safe: without a known phase no conditional order triggers; say so once per market and day. */
function warnIfPhaseUnknown(
  context: LoopContext,
  input: { readonly market: string; readonly barStartMs: number; readonly tradingDate: string },
): void {
  if (context.timeline.phaseAt(input.market, input.barStartMs) !== null) return;
  const key = `${input.market}:${input.tradingDate}`;
  if (context.unknownPhaseWarned.has(key)) return;
  context.unknownPhaseWarned.add(key);
  context.runtime.log.warn(
    { market: input.market, tradingDate: input.tradingDate },
    "session phase unknown for this bar; conditional orders are not evaluated until a sys:session event arrives",
  );
}

async function processBarEntry(context: LoopContext, entry: BarEntry): Promise<void> {
  const { bar } = entry;
  if (bar === null) return;
  const barTs = new Date(bar.startMs);
  await context.settlement.onMarketTime(barTs);
  const tradingDate = tradingDateOf(barTs);
  const orderIds = await listOpenOrderIds(context.runtime.db, { symbol: entry.symbol, tradingDate });
  for (const orderId of orderIds) {
    await fillOrderOnBar(context, { orderId, bar });
  }
  const instrument = await loadTradableInstrument(context.runtime.db, entry.symbol);
  const conditionalMarket =
    instrument === undefined || instrument.kind === "future" || instrument.exchange === "INDEX" ? null : instrument.exchange;
  if (conditionalMarket !== null) warnIfPhaseUnknown(context, { market: conditionalMarket, barStartMs: bar.startMs, tradingDate });
  // R2: base instruments only; BR-136: continuous-session bars only.
  if (
    conditionalMarket !== null &&
    isContinuousBar({ timeline: context.timeline, market: conditionalMarket, barStartMs: bar.startMs, tradingDate })
  ) {
    const outcome = await triggerConditionalsOnBar(context.runtime, {
      symbol: entry.symbol,
      bar,
      timeline: context.timeline,
      market: conditionalMarket,
      failures: context.orderFailures,
    });
    if (Object.values(outcome).some((count) => count > 0)) {
      context.runtime.log.info({ symbol: entry.symbol, barStartMs: bar.startMs, ...outcome }, "conditional orders evaluated on bar");
    }
  }
  if (instrument?.kind === "future") {
    context.marks.update(entry.symbol, bar.close);
    const phase = await readDerivativesPhase(context.runtime.redis, context.runtime.log);
    await runRiskCheck(
      { ...context.runtime, marks: context.marks },
      { symbol: entry.symbol, barTs, phase },
    );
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

type Enqueue = (task: () => Promise<void>) => void;
type EnqueueAfter = (delayMs: number, task: () => Promise<void>) => void;

/**
 * Session-end and auction-end expiry wait on a timer, not inside the serialized
 * queue, so MKT fills and settlement ticks are not held up behind the wait.
 * CLOSED: expire every open order of the market (Ruling 20). CONT: expire the
 * market's unfilled ATO orders once the 09:15 auction bar has closed and been
 * drained (ruling I8); the bar path also expires them on the first later bar.
 */
function handleSessionEvent(
  context: LoopContext,
  input: { readonly event: SessionEvent; readonly enqueueAfter: EnqueueAfter },
): void {
  const { runtime } = context;
  const { event, enqueueAfter } = input;
  const throughTradingDate = tradingDateOf(new Date(event.ts));
  if (event.phase === "CLOSED") {
    enqueueAfter(runtime.graceMs ?? EXPIRY_GRACE_MS, async () => {
      await drainStream(context);
      await expireOpenOrders(runtime, { market: event.market, throughTradingDate });
    });
  }
  if (event.phase === "CONT") {
    enqueueAfter(runtime.auctionSettleMs ?? AUCTION_SETTLE_MS, async () => {
      await drainStream(context);
      await expireOpenOrders(runtime, { market: event.market, throughTradingDate, type: "ATO" });
    });
  }
}

function attachSubscriptions(
  context: LoopContext,
  input: { readonly replayClock: ReplayMarketClock | null; readonly enqueue: Enqueue; readonly enqueueAfter: EnqueueAfter },
): void {
  const { runtime, settlement } = context;
  const { replayClock, enqueue, enqueueAfter } = input;
  const sysSessionChannel = runtime.channels.sysSession ?? SYS_SESSION_CHANNEL;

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
    if (message.kind === "session") {
      context.timeline.record(message);
      handleSessionEvent(context, { event: message, enqueueAfter });
    }
  });
}

async function runStartup(context: LoopContext): Promise<void> {
  const { runtime, settlement } = context;
  const today = tradingDateOf(runtime.now());
  await seedPhaseTimeline(runtime, {
    timeline: context.timeline,
    markets: BASE_MARKETS,
    tradingDate: runtime.marketClockMode === "live" ? today : null,
  });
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

/** Subscriber work runs one task at a time; a failed task is logged and the queue continues. */
function createTaskQueue(log: MatcherRuntime["log"]) {
  let tail = Promise.resolve();
  const delayed = new Set<ReturnType<typeof setTimeout>>();
  const enqueue: Enqueue = (task) => {
    tail = tail.then(task).catch((error: unknown) => {
      log.error({ err: error }, "matcher subscriber task failed");
    });
  };
  const enqueueAfter: EnqueueAfter = (delayMs, task) => {
    const timer = setTimeout(() => {
      delayed.delete(timer);
      enqueue(task);
    }, delayMs);
    delayed.add(timer);
  };
  return {
    enqueue,
    enqueueAfter,
    idle: () => tail,
    cancelDelayed: () => {
      for (const timer of delayed) clearTimeout(timer);
    },
  };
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
    marks: runtime.marks ?? new FuturesMarkBook(),
    settlement,
    streamOptions,
    ack,
    orderFailures: new OrderFailureTracker(runtime.log),
    timeline: new PhaseTimeline(),
    unknownPhaseWarned: new Set(),
  };

  await ensureBarGroup(runtime.redis, streamOptions);
  const queue = createTaskQueue(runtime.log);
  attachSubscriptions(context, { replayClock, enqueue: queue.enqueue, enqueueAfter: queue.enqueueAfter });
  await runtime.subscriber.subscribe(
    runtime.channels.tradeOrders,
    runtime.channels.sysSession ?? SYS_SESSION_CHANNEL,
  );
  await runStartup(context);

  const settleTimer =
    runtime.marketClockMode === "live"
      ? startSettlementTimer({
          settlement, now: effectiveDeps.now, log: runtime.log, intervalMs: SETTLEMENT_CHECK_INTERVAL_MS,
        })
      : null;

  try {
    await runStreamLoop(context, signal);
    await queue.idle();
  } finally {
    if (settleTimer !== null) clearInterval(settleTimer);
    queue.cancelDelayed();
  }
}

