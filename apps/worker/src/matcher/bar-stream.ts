import { bar1mSchema } from "@gemtrade/contracts";
import type { BarInput } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";

import type { WorkerLogger } from "../publish.js";

export const BARS_STREAM = "md:bars:1m";
export const MATCHER_GROUP = "matcher";
export const BARS_15M_STREAM = "md:bars:15m";
export const MATCHER_15M_GROUP = "matcher15";
const DEFAULT_BLOCK_MS = 1000;
const DEFAULT_BATCH_COUNT = 200;
const FIELD_PAIR_STEP = 2;

export type BarStreamKind = "1m" | "15m";

export interface BarStreamOptions {
  readonly stream: string;
  readonly group: string;
  readonly consumer: string;
  readonly blockMs: number;
  readonly count: number;
}

export interface BarEntry {
  readonly id: string;
  readonly symbol: string;
  readonly bar: BarInput | null;
}

export function defaultBarStreamOptions(consumer: string): BarStreamOptions {
  return {
    stream: BARS_STREAM,
    group: MATCHER_GROUP,
    consumer,
    blockMs: DEFAULT_BLOCK_MS,
    count: DEFAULT_BATCH_COUNT,
  };
}

export function defaultBar15mStreamOptions(consumer: string): BarStreamOptions {
  return {
    stream: BARS_15M_STREAM,
    group: MATCHER_15M_GROUP,
    consumer,
    blockMs: DEFAULT_BLOCK_MS,
    count: DEFAULT_BATCH_COUNT,
  };
}

export async function ensureBarGroup(redis: Redis, options: BarStreamOptions): Promise<void> {
  try {
    await redis.xgroup("CREATE", options.stream, options.group, "$", "MKSTREAM");
  } catch (error) {
    if (error instanceof Error && error.message.includes("BUSYGROUP")) {
      return;
    }
    throw error;
  }
}

/**
 * `fields` is null when XREADGROUP re-reads a pending id that MAXLEN trimming
 * already deleted; such an entry carries no bar and is acked like a skipped one.
 */
export function parseBarEntry(
  id: string,
  fields: readonly string[] | null,
  log?: WorkerLogger,
): BarEntry {
  if (fields === null) {
    log?.warn({ id }, "pending bar stream entry was trimmed from the stream; acking it");
    return { id, symbol: "", bar: null };
  }
  const map = new Map<string, string>();
  for (let index = 0; index + 1 < fields.length; index += FIELD_PAIR_STEP) {
    map.set(fields[index]!, fields[index + 1]!);
  }
  const symbol = map.get("sym") ?? "";
  const closed = map.get("closed");
  const rawBar = map.get("b");
  if (closed !== "true" || rawBar === undefined || symbol.length === 0) {
    return { id, symbol, bar: null };
  }
  try {
    const parsed = bar1mSchema.safeParse(JSON.parse(rawBar));
    if (!parsed.success) {
      log?.warn({ id, symbol }, "invalid bar tuple on bar stream");
      return { id, symbol, bar: null };
    }
    const [startMs, open, high, low, close, volume] = parsed.data;
    return { id, symbol, bar: { startMs, open, high, low, close, volume } };
  } catch (error) {
    log?.warn({ err: error, id, symbol }, "malformed bar JSON on bar stream");
    return { id, symbol, bar: null };
  }
}

type RawStreamReply = [string, [string, string[] | null][]][] | null;

export async function readBarBatch(
  redis: Redis,
  input: { readonly options: BarStreamOptions; readonly pending: boolean; readonly log?: WorkerLogger },
): Promise<BarEntry[]> {
  const { options, pending, log } = input;
  const cursor = pending ? "0" : ">";
  const reply = (
    pending || options.blockMs <= 0
      ? await redis.xreadgroup(
          "GROUP",
          options.group,
          options.consumer,
          "COUNT",
          options.count,
          "STREAMS",
          options.stream,
          cursor,
        )
      : await redis.xreadgroup(
          "GROUP",
          options.group,
          options.consumer,
          "COUNT",
          options.count,
          "BLOCK",
          options.blockMs,
          "STREAMS",
          options.stream,
          cursor,
        )
  ) as RawStreamReply;

  if (reply === null || reply.length === 0) {
    return [];
  }
  const entries = reply[0]?.[1] ?? [];
  return entries.map(([id, fields]) => parseBarEntry(id, fields, log));
}
