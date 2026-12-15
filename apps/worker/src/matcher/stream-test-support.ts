import { randomUUID } from "node:crypto";

import type { DB } from "@gemtrade/db";
import type { BarInput } from "@gemtrade/trading-core";
import { loadRuleSet } from "@gemtrade/trading-store";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import type { MatcherDeps } from "./matcher-deps.js";
import { runMatcher } from "./matcher.js";
import { silentLog, waitUntil } from "./test-support.js";

const REDIS_PAIR = 2;
const MATCHER_ONLY = 1;
const MATCHER_AND_LISTENER = 2;
const TEST_BLOCK_MS = 50;

export interface RunMatcherUntilDrainedInput {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly sub: Redis;
  readonly now: () => Date;
  readonly stream: string;
  readonly lastId: string;
  readonly until?: () => Promise<boolean>;
  readonly log?: MatcherDeps["log"];
  readonly channel?: string;
}

export async function xaddBars(
  redis: Redis,
  input: { readonly stream: string; readonly symbol: string; readonly bars: readonly BarInput[] },
): Promise<string> {
  let lastId = "";
  for (const entry of input.bars) {
    lastId = (await redis.xadd(
      input.stream,
      "*",
      "v",
      "1",
      "sym",
      input.symbol,
      "b",
      JSON.stringify([entry.startMs, entry.open, entry.high, entry.low, entry.close, entry.volume]),
      "closed",
      "true",
    ))!;
  }
  return lastId;
}

export async function groupDrained(
  redis: Redis,
  input: { readonly stream: string; readonly group: string; readonly lastId: string },
): Promise<boolean> {
  const groups = (await redis.xinfo("GROUPS", input.stream)) as unknown[][];
  for (const fields of groups) {
    const info = new Map<string, unknown>();
    for (let index = 0; index < fields.length; index += REDIS_PAIR) info.set(String(fields[index]), fields[index + 1]);
    if (info.get("name") === input.group) {
      return Number(info.get("pending")) === 0 && info.get("last-delivered-id") === input.lastId;
    }
  }
  return false;
}

/** A fresh matcher process (new timeline, new failure tracker) that runs until every entry up to `lastId` is acked. */
export async function runMatcherUntilDrained(input: RunMatcherUntilDrainedInput): Promise<void> {
  const group = `g-${randomUUID()}`;
  const channel = input.channel ?? `test:to:${randomUUID()}`;
  await input.redis.xgroup("CREATE", input.stream, group, "0", "MKSTREAM");
  const controller = new AbortController();
  const running = runMatcher(
    {
      db: input.db,
      redis: input.redis,
      subscriber: input.sub,
      rules: (date) => loadRuleSet(input.db, date),
      now: input.now,
      marketClockMode: "live",
      log: input.log ?? silentLog,
      stream: input.stream,
      group,
      consumer: "cond-test",
      blockMs: TEST_BLOCK_MS,
      graceMs: 0,
      channels: { tradeOrders: channel, sysSession: `test:sys:${randomUUID()}` },
    },
    controller.signal,
  );
  try {
    await waitUntil(async () => {
      const reply = (await input.redis.pubsub("NUMSUB", channel)) as [string, number];
      return Number(reply[1]) >= (input.channel === undefined ? MATCHER_ONLY : MATCHER_AND_LISTENER);
    }, `the matcher subscription on ${channel}`);
    await waitUntil(
      () => groupDrained(input.redis, { stream: input.stream, group, lastId: input.lastId }),
      "the matcher to ack every bar",
    );
    if (input.until !== undefined) await waitUntil(input.until, "the expected conditional state");
  } finally {
    controller.abort();
    await running;
    await input.sub.unsubscribe();
  }
}
