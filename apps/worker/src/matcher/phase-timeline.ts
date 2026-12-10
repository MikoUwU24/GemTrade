import { type SessionPhase, sessionPhaseSchema } from "@gemtrade/contracts";
import { atoAuctionBarStartMs, minuteStartMs, tradingDateOf } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";
import { z } from "zod";

import type { MatcherDeps } from "./matcher-deps.js";

/** One trading day has ~6 transitions (ATO, CONT, BREAK, CONT, ATC, CLOSED); keep about two days. */
const MAX_TRANSITIONS_PER_MARKET = 16;
const ATO_MARKET = "HOSE";
/** HOSE hours drive every VN market (processor `DEFAULT_VN_MARKET`); replay publishes only HOSE events. */
const FALLBACK_MARKET = "HOSE";
const SYS_STATE_KEY = "sys:state";
const PHASE_FIELD_PREFIX = "phase:";

export interface PhaseTransition {
  readonly market: string;
  readonly phase: SessionPhase;
  readonly ts: number;
}

/**
 * Per-market session phase history from `sys:session`, so a bar is judged by the phase at its own
 * start time, not by the phase when it happens to be processed (BR-136).
 */
export class PhaseTimeline {
  private readonly byMarket = new Map<string, { phase: SessionPhase; minuteMs: number }[]>();

  record(event: PhaseTransition): void {
    const transitions = this.byMarket.get(event.market) ?? [];
    // A transition stamped inside a minute governs that whole 1m bar (bars are keyed by minute start).
    const minuteMs = minuteStartMs(event.ts);
    const insertAt = transitions.findIndex((transition) => transition.minuteMs > minuteMs);
    const entry = { phase: event.phase, minuteMs };
    const previous = insertAt === -1 ? transitions.at(-1) : transitions[insertAt - 1];
    // A re-sent phase (reconnect snapshot, looping replay) is not a transition; keep the history short.
    if (previous?.phase === event.phase) return;
    if (insertAt === -1) transitions.push(entry);
    else transitions.splice(insertAt, 0, entry);
    if (transitions.length > MAX_TRANSITIONS_PER_MARKET) transitions.shift();
    this.byMarket.set(event.market, transitions);
  }

  /** Startup snapshot; never overrides a live event already recorded for the market. */
  seed(event: PhaseTransition): void {
    if (this.byMarket.has(event.market)) return;
    this.record(event);
  }

  phaseAt(market: string, atMs: number): SessionPhase | null {
    const transitions = this.byMarket.get(market) ?? this.byMarket.get(FALLBACK_MARKET);
    if (transitions === undefined) return null;
    let phase: SessionPhase | null = null;
    for (const transition of transitions) {
      if (transition.minuteMs > atMs) break;
      phase = transition.phase;
    }
    return phase;
  }
}

/** BR-136: conditional orders trigger only on continuous-session bars, never on the HOSE ATO auction bar. */
export function isContinuousBar(input: {
  readonly timeline: PhaseTimeline;
  readonly market: string;
  readonly barStartMs: number;
  readonly tradingDate: string;
}): boolean {
  if (input.timeline.phaseAt(input.market, input.barStartMs) !== "CONT") return false;
  return !(input.market === ATO_MARKET && input.barStartMs === atoAuctionBarStartMs(input.tradingDate));
}

const phaseSnapshotSchema = z.object({ phase: sessionPhaseSchema, ts: z.number().int().nonnegative() });

/** Seeds from `sys:state` fields `phase:<market>` = `{"phase","ts"}` (written by the processor). */
export async function seedPhaseTimeline(
  deps: { readonly redis: Redis; readonly log: MatcherDeps["log"] },
  input: {
    readonly timeline: PhaseTimeline;
    readonly markets: readonly string[];
    /** Live: ignore a snapshot from another day. Null in replay, where the wall clock says nothing about the bars. */
    readonly tradingDate: string | null;
  },
): Promise<void> {
  for (const market of input.markets) {
    const raw = await deps.redis.hget(SYS_STATE_KEY, `${PHASE_FIELD_PREFIX}${market}`);
    if (raw === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      deps.log.warn({ err: error, market, raw }, "malformed phase JSON in sys:state; timeline not seeded");
      continue;
    }
    const snapshot = phaseSnapshotSchema.safeParse(parsed);
    if (!snapshot.success) {
      deps.log.warn({ market, raw }, "invalid phase in sys:state; timeline not seeded");
      continue;
    }
    if (input.tradingDate !== null && tradingDateOf(new Date(snapshot.data.ts)) !== input.tradingDate) {
      deps.log.info({ market, raw }, "sys:state phase is from another trading date; timeline not seeded");
      continue;
    }
    input.timeline.seed({ market, phase: snapshot.data.phase, ts: snapshot.data.ts });
  }
}
