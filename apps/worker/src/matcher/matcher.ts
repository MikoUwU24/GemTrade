import {
  INTERNATIONAL_MARKET_IDS,
  type InternationalMarket,
  isInternationalMarket,
  MARKET_TIME_ZONE,
  sysMessageSchema,
  tradeOrderEventSchema,
  type SessionEvent,
} from "@gemtrade/contracts";
import {
  type BarFeed,
  type BarInput,
  isInSession,
  ReplayMarketClock,
  tradingDateOf,
  usBarEnd,
} from "@gemtrade/trading-core";
import {
  listOpenOrderIds,
  listUnfilledMarketOrderIds,
  loadMarketSessionWindow,
  loadTradableInstrument,
  type LoadedInstrument,
  type MarketSessionWindow,
} from "@gemtrade/trading-store";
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
  BARS_15M_STREAM,
  BARS_STREAM,
  type BarStreamKind,
  type BarStreamOptions,
  ensureBarGroup,
  MATCHER_15M_GROUP,
  MATCHER_GROUP,
  readBarBatch,
} from "./bar-stream.js";
import {
  EXPIRY_GRACE_MS,
  expireOpenOrders,
  expireStaleOrders,
  expireUsOrdersAfterLastBar,
  expireUsOrdersIfClosed,
} from "./expiry.js";
import { fillMarketOrderNow } from "./market-order.js";
import { OrderFailureTracker } from "./order-failures.js";
import { isContinuousBar, PhaseTimeline, seedPhaseTimeline } from "./phase-timeline.js";
import { isRetryableMatcherError } from "./retryable.js";
import { notifyUsDegraded } from "./us-degraded-notify.js";
import { resolveUsBarFeed } from "./us-freshness.js";

const SYS_SESSION_CHANNEL = "sys:session";
const DEFAULT_BLOCK_MS = 1000;
const DEFAULT_COUNT = 200;
const ERROR_BACKOFF_MS = 1000;
const ONE_MINUTE_MS = 60_000;
const US_EXPIRY_CHECK_INTERVAL_MS = 15_000;
/** The 09:15 auction bar closes one minute after the CONT event; then the processor's flush grace. */
const AUCTION_SETTLE_MS = ONE_MINUTE_MS + EXPIRY_GRACE_MS;
const DERIVATIVES_MARKET = "DERIVATIVES";
const VN_MARKETS = ["HOSE", "HNX", "UPCOM", DERIVATIVES_MARKET] as const;

/** R2 superseded by FR1: futures evaluate on the DERIVATIVES phase; index rows never carry orders. */
export function conditionalMarketOf(instrument: Pick<LoadedInstrument, "kind" | "exchange">): string | null {
  if (instrument.exchange === "INDEX") return null;
  return instrument.kind === "future" ? DERIVATIVES_MARKET : instrument.exchange;
}

export interface MatcherRuntime extends MatcherDeps {
  readonly subscriber: Redis;
  readonly marketClockMode: "live" | "replay";
  readonly marks?: FuturesMarkBook;
  readonly stream?: string;
  readonly group?: string;
  readonly stream15m?: string | null;
  readonly group15m?: string;
  readonly consumer?: string;
  readonly blockMs?: number;
  readonly graceMs?: number;
  readonly auctionSettleMs?: number;
  readonly usExpiryCheckIntervalMs?: number;
  readonly acknowledge?: (ids: readonly string[]) => Promise<void>;
  readonly acknowledge15m?: (ids: readonly string[]) => Promise<void>;
  readonly channels: {
    readonly tradeOrders: string;
    readonly sysSession?: string;
  };
}

interface StreamBinding {
  readonly kind: BarStreamKind;
  readonly options: BarStreamOptions;
  readonly reader: Redis;
  readonly ack: (ids: readonly string[]) => Promise<void>;
}

interface LoopContext {
  readonly runtime: MatcherRuntime;
  readonly marks: FuturesMarkBook;
  readonly vnSettlement: SettlementTrigger;
  /** One trigger per international market: lots settle on each market's own calendar date (BR-185). */
  readonly intlSettlements: Readonly<Record<InternationalMarket, SettlementTrigger>>;
  readonly streams: readonly StreamBinding[];
  readonly orderFailures: OrderFailureTracker;
  readonly timeline: PhaseTimeline;
  /** `${market}:${tradingDate}` already warned about an unknown phase (one warning per market and day). */
  readonly unknownPhaseWarned: Set<string>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fillOrderOnBar(
  context: LoopContext,
  input: { readonly orderId: string; readonly bar: BarInput; readonly feed?: BarFeed },
): Promise<void> {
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

async function processVnBarEntry(
  context: LoopContext,
  input: { readonly symbol: string; readonly bar: BarInput; readonly instrument: LoadedInstrument },
): Promise<void> {
  const { symbol, bar, instrument } = input;
  const barTs = new Date(bar.startMs);
  await context.vnSettlement.onMarketTime(barTs);
  const tradingDate = tradingDateOf(barTs);
  const orderIds = await listOpenOrderIds(context.runtime.db, { symbol, tradingDate });
  for (const orderId of orderIds) {
    await fillOrderOnBar(context, { orderId, bar });
  }
  const conditionalMarket = conditionalMarketOf(instrument);
  if (conditionalMarket !== null) warnIfPhaseUnknown(context, { market: conditionalMarket, barStartMs: bar.startMs, tradingDate });
  // FR1 / BR-136: continuous-session bars only (base and futures; index rows are excluded).
  if (
    conditionalMarket !== null &&
    isContinuousBar({ timeline: context.timeline, market: conditionalMarket, barStartMs: bar.startMs, tradingDate })
  ) {
    const outcome = await triggerConditionalsOnBar(context.runtime, {
      symbol,
      bar,
      timeline: context.timeline,
      market: conditionalMarket,
      failures: context.orderFailures,
      marks: context.marks,
    });
    if (Object.values(outcome).some((count) => count > 0)) {
      context.runtime.log.info({ symbol, barStartMs: bar.startMs, ...outcome }, "conditional orders evaluated on bar");
    }
  }
  if (instrument.kind === "future") {
    context.marks.update(symbol, bar.close);
    const phase = await readDerivativesPhase(context.runtime.redis, context.runtime.log);
    await runRiskCheck(
      { ...context.runtime, marks: context.marks },
      { symbol, barTs, phase },
    );
  }
}

/**
 * International bars (US 1m/15m, EU/JP 15m only): bars outside the regular session, or inside the
 * TSE lunch break, never fill (R17, D6); once the bar ending at `closes_at` was matched, the
 * symbol's remaining orders of that session expire (C1, BR-187).
 */
async function processInternationalBarEntry(
  context: LoopContext,
  input: { readonly market: InternationalMarket; readonly symbol: string; readonly bar: BarInput; readonly streamKind: BarStreamKind },
): Promise<void> {
  const { market, symbol, bar, streamKind } = input;
  if (market !== "us" && streamKind !== "15m") {
    context.runtime.log.warn({ symbol, market, streamKind }, "EU/JP bar arrived on the 1m stream; only 15-minute delayed bars are matched");
    return;
  }
  const feed = await resolveUsBarFeed(
    { db: context.runtime.db, redis: context.runtime.redis, log: context.runtime.log },
    { symbol, streamKind },
  );
  if (feed === null) return;
  const barTs = new Date(bar.startMs);
  await context.intlSettlements[market].onMarketTime(barTs);
  const tradingDate = tradingDateOf(barTs, MARKET_TIME_ZONE[market]);
  const session = await loadMarketSessionWindow(context.runtime.db, { market, tradingDate });
  if (!isInMarketSession(session, barTs)) {
    context.runtime.log.debug({ symbol, market, barStartMs: bar.startMs, streamKind }, "bar outside the regular session; skipping");
    return;
  }
  const orderIds = await listOpenOrderIds(context.runtime.db, { symbol, tradingDate });
  for (const orderId of orderIds) {
    await fillOrderOnBar(context, { orderId, bar, feed });
  }
  const barEnd = usBarEnd({ start: barTs, feed });
  await expireUsOrdersAfterLastBar(context.runtime, { symbol, tradingDate, barEnd, session, market });
}

function isInMarketSession(session: MarketSessionWindow | null, barStart: Date): session is MarketSessionWindow {
  if (session === null) return false;
  return isInSession({ ...session, breakStartsAt: session.breakStartsAt ?? null, breakEndsAt: session.breakEndsAt ?? null }, barStart);
}

async function processBarEntry(
  context: LoopContext,
  input: { readonly entry: BarEntry; readonly streamKind: BarStreamKind },
): Promise<void> {
  const { entry, streamKind } = input;
  const { bar } = entry;
  if (bar === null) return;
  const instrument = await loadTradableInstrument(context.runtime.db, entry.symbol);
  if (instrument === undefined) return;
  if (isInternationalMarket(instrument.market)) {
    await processInternationalBarEntry(context, { market: instrument.market, symbol: entry.symbol, bar, streamKind });
    return;
  }
  if (streamKind === "15m") {
    context.runtime.log.warn({ symbol: entry.symbol, streamKind }, "VN bar arrived on 15m stream; skipping");
    return;
  }
  await processVnBarEntry(context, { symbol: entry.symbol, bar, instrument });
}

/**
 * Acks each entry as soon as it is processed, so a retryable error (lock
 * timeout, lost connection) re-reads only the entries not yet done; fills are
 * idempotent per (order, bar), so a re-read entry never fills twice.
 */
async function processBarEntries(
  context: LoopContext,
  input: { readonly binding: StreamBinding; readonly entries: readonly BarEntry[] },
): Promise<void> {
  for (const entry of input.entries) {
    await processBarEntry(context, { entry, streamKind: input.binding.kind });
    await input.binding.ack([entry.id]);
  }
}

async function drainSingleStream(context: LoopContext, binding: StreamBinding): Promise<void> {
  const nonBlocking = { ...binding.options, blockMs: 0 };
  while (true) {
    const pending = await readBarBatch(context.runtime.redis, { options: nonBlocking, pending: true, log: context.runtime.log });
    if (pending.length > 0) {
      await processBarEntries(context, { binding, entries: pending });
      continue;
    }
    const fresh = await readBarBatch(context.runtime.redis, { options: nonBlocking, pending: false, log: context.runtime.log });
    if (fresh.length === 0) break;
    await processBarEntries(context, { binding, entries: fresh });
  }
}

async function drainStreams(context: LoopContext): Promise<void> {
  for (const binding of context.streams) {
    await drainSingleStream(context, binding);
  }
}

async function settleAllMarkets(context: LoopContext, now: Date): Promise<void> {
  await context.vnSettlement.onMarketTime(now);
  for (const market of INTERNATIONAL_MARKET_IDS) {
    await context.intlSettlements[market].onMarketTime(now);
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
      await drainStreams(context);
      await expireOpenOrders(runtime, { market: event.market, throughTradingDate });
    });
  }
  if (event.phase === "CONT") {
    enqueueAfter(runtime.auctionSettleMs ?? AUCTION_SETTLE_MS, async () => {
      await drainStreams(context);
      await expireOpenOrders(runtime, { market: event.market, throughTradingDate, type: "ATO" });
    });
  }
}

function attachSubscriptions(
  context: LoopContext,
  input: { readonly replayClock: ReplayMarketClock | null; readonly enqueue: Enqueue; readonly enqueueAfter: EnqueueAfter },
): void {
  const { runtime } = context;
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
      enqueue(async () => {
        await settleAllMarkets(context, replayClock.now());
      });
    }
    if (message.kind === "session") {
      context.timeline.record(message);
      handleSessionEvent(context, { event: message, enqueueAfter });
    }
  });
}

async function runStartup(context: LoopContext): Promise<void> {
  const { runtime } = context;
  const now = runtime.now();
  const vnToday = tradingDateOf(now, MARKET_TIME_ZONE.vn);
  await seedPhaseTimeline(runtime, {
    timeline: context.timeline,
    markets: VN_MARKETS,
    tradingDate: runtime.marketClockMode === "live" ? vnToday : null,
  });
  if (runtime.marketClockMode === "live") {
    await settleAllMarkets(context, now);
    await expireStaleOrders(runtime, vnToday, "vn");
    for (const market of INTERNATIONAL_MARKET_IDS) {
      await expireStaleOrders(runtime, tradingDateOf(now, MARKET_TIME_ZONE[market]), market);
    }
  }
  for (const orderId of await listUnfilledMarketOrderIds(runtime.db, vnToday)) {
    await fillMarketOrderNow(runtime, orderId);
  }
}

async function runStreamLoop(
  context: LoopContext,
  input: { readonly binding: StreamBinding; readonly signal: AbortSignal },
): Promise<void> {
  const { binding, signal } = input;
  let readPending = true;
  while (!signal.aborted) {
    try {
      const entries = await readBarBatch(binding.reader, {
        options: binding.options,
        pending: readPending,
        log: context.runtime.log,
      });
      if (readPending && entries.length === 0) {
        readPending = false;
        continue;
      }
      await processBarEntries(context, { binding, entries });
    } catch (error) {
      if (signal.aborted) break;
      context.runtime.log.error(
        { err: error, stream: binding.options.stream, group: binding.options.group },
        "matcher stream loop error; retrying pending",
      );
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

function createStreamBinding(
  runtime: MatcherRuntime,
  input: {
    readonly kind: BarStreamKind;
    readonly options: BarStreamOptions;
    readonly acknowledge?: (ids: readonly string[]) => Promise<void>;
  },
): StreamBinding {
  const reader = runtime.redis.duplicate();
  reader.on("error", (error: unknown) => {
    runtime.log.error({ err: error, stream: input.options.stream }, "valkey stream reader error");
  });
  return {
    kind: input.kind,
    options: input.options,
    reader,
    ack:
      input.acknowledge ??
      (async (ids) => {
        await runtime.redis.xack(input.options.stream, input.options.group, ...ids);
      }),
  };
}

function buildStreamBindings(runtime: MatcherRuntime): readonly StreamBinding[] {
  const consumer = runtime.consumer ?? "matcher-1";
  const blockMs = runtime.blockMs ?? DEFAULT_BLOCK_MS;
  const bindings: StreamBinding[] = [
    createStreamBinding(runtime, {
      kind: "1m",
      options: {
        stream: runtime.stream ?? BARS_STREAM,
        group: runtime.group ?? MATCHER_GROUP,
        consumer,
        blockMs,
        count: DEFAULT_COUNT,
      },
      ...(runtime.acknowledge === undefined ? {} : { acknowledge: runtime.acknowledge }),
    }),
  ];
  const resolvedStream15m =
    runtime.stream15m === undefined
      ? runtime.stream === undefined
        ? BARS_15M_STREAM
        : null
      : runtime.stream15m;
  if (resolvedStream15m !== null) {
    bindings.push(
      createStreamBinding(runtime, {
        kind: "15m",
        options: {
          stream: resolvedStream15m,
          group: runtime.group15m ?? MATCHER_15M_GROUP,
          consumer,
          blockMs,
          count: DEFAULT_COUNT,
        },
        ...(runtime.acknowledge15m === undefined ? {} : { acknowledge: runtime.acknowledge15m }),
      }),
    );
  }
  return bindings;
}

/**
 * Every interval, for one international market: expire prior-day orders once per date rollover in the
 * market's time zone, tell US users with pending orders when the session is degraded (BR-176, once
 * per outage), then run the close-expiry stages of today's session (realtime at the close, delayed by
 * close + 30 min, nothing while degraded) until the `all` stage has run.
 */
function startCloseExpiryTimer(
  context: LoopContext,
  input: { readonly market: InternationalMarket; readonly enqueue: Enqueue; readonly intervalMs: number },
): ReturnType<typeof setInterval> {
  const { market } = input;
  let checkQueued = false;
  let lastStaleDate: string | null = null;
  let lastExpiredDate: string | null = null;
  let lastDeferredDate: string | null = null;
  const graceMs = context.runtime.graceMs ?? EXPIRY_GRACE_MS;

  return setInterval(() => {
    if (checkQueued) return;
    checkQueued = true;
    input.enqueue(async () => {
      try {
        const now = context.runtime.now();
        const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE[market]);
        // Expire prior-day stale orders once per date rollover, including weekends/holidays.
        if (lastStaleDate !== tradingDate) {
          await expireStaleOrders(context.runtime, tradingDate, market);
          lastStaleDate = tradingDate;
        }
        if (market === "us") await notifyUsDegraded(context.runtime, { now });
        if (lastExpiredDate === tradingDate) return;

        const session = await loadMarketSessionWindow(context.runtime.db, { market, tradingDate });
        if (session === null || now.getTime() < session.closesAt.getTime() + graceMs) return;

        await drainStreams(context);
        const result = await expireUsOrdersIfClosed(context.runtime, { market, now, session, graceMs });
        if (result.stage === "all") lastExpiredDate = tradingDate;
        if (result.stage === "deferred_degraded" && lastDeferredDate !== tradingDate) {
          lastDeferredDate = tradingDate;
          context.runtime.log.warn(
            { market, tradingDate, closesAt: session.closesAt.toISOString() },
            "session degraded at the close; pending orders kept until back-fill or the date rollover (BR-176)",
          );
        }
      } finally {
        checkQueued = false;
      }
    });
  }, input.intervalMs);
}

function startLiveTimers(
  context: LoopContext,
  enqueue: Enqueue,
): readonly ReturnType<typeof setInterval>[] {
  if (context.runtime.marketClockMode !== "live") return [];
  const settleTimer = startSettlementTimer({
    settlement: {
      onMarketTime: async (now) => {
        await settleAllMarkets(context, now);
      },
    },
    now: context.runtime.now,
    log: context.runtime.log,
    intervalMs: SETTLEMENT_CHECK_INTERVAL_MS,
  });
  const intervalMs = context.runtime.usExpiryCheckIntervalMs ?? US_EXPIRY_CHECK_INTERVAL_MS;
  const expiryTimers = INTERNATIONAL_MARKET_IDS.map((market) => startCloseExpiryTimer(context, { market, enqueue, intervalMs }));
  return [settleTimer, ...expiryTimers];
}

export async function runMatcher(runtime: MatcherRuntime, signal: AbortSignal): Promise<void> {
  const streams = buildStreamBindings(runtime);
  const replayClock = runtime.marketClockMode === "replay" ? new ReplayMarketClock() : null;
  const effectiveDeps: MatcherRuntime =
    replayClock === null ? runtime : { ...runtime, now: () => replayClock.now() };
  const context: LoopContext = {
    runtime: effectiveDeps,
    marks: runtime.marks ?? new FuturesMarkBook(),
    vnSettlement: new SettlementTrigger({ db: runtime.db, log: runtime.log, market: "vn" }),
    intlSettlements: Object.fromEntries(
      INTERNATIONAL_MARKET_IDS.map((market) => [market, new SettlementTrigger({ db: runtime.db, log: runtime.log, market })]),
    ) as Record<InternationalMarket, SettlementTrigger>,
    streams,
    orderFailures: new OrderFailureTracker(runtime.log),
    timeline: new PhaseTimeline(),
    unknownPhaseWarned: new Set(),
  };

  const queue = createTaskQueue(runtime.log);
  let timers: readonly ReturnType<typeof setInterval>[] = [];
  try {
    for (const binding of streams) {
      await ensureBarGroup(runtime.redis, binding.options);
    }
    attachSubscriptions(context, { replayClock, enqueue: queue.enqueue, enqueueAfter: queue.enqueueAfter });
    await runtime.subscriber.subscribe(
      runtime.channels.tradeOrders,
      runtime.channels.sysSession ?? SYS_SESSION_CHANNEL,
    );
    await runStartup(context);
    timers = startLiveTimers(context, queue.enqueue);
    await Promise.all(streams.map((binding) => runStreamLoop(context, { binding, signal })));
    await queue.idle();
  } finally {
    for (const timer of timers) clearInterval(timer);
    queue.cancelDelayed();
    await Promise.allSettled(streams.map((binding) => binding.reader.quit()));
  }
}

