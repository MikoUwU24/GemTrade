import { TRADE_ORDERS_CHANNEL } from "@gemtrade/contracts";
import { closeDb, createDb } from "@gemtrade/db";
import type { RuleSet } from "@gemtrade/trading-core";
import { loadRuleSet } from "@gemtrade/trading-store";
import { Redis } from "ioredis";

import { loadWorkerConfig } from "./config.js";
import { runMatcher } from "./matcher/matcher.js";
import type { WorkerLogger } from "./publish.js";

const log: WorkerLogger = {
  info: (data, message) => console.log(JSON.stringify({ level: "info", message, data })),
  warn: (data, message) => console.warn(JSON.stringify({ level: "warn", message, data })),
  error: (data, message) => console.error(JSON.stringify({ level: "error", message, data })),
  debug: () => undefined,
};

const config = loadWorkerConfig();
const db = createDb(config.databaseUrl);
const redis = new Redis(config.valkeyUrl);
const subscriber = new Redis(config.valkeyUrl);
const rulesCache = new Map<string, Promise<RuleSet>>();

function getRules(tradingDate: string): Promise<RuleSet> {
  let cached = rulesCache.get(tradingDate);
  if (cached === undefined) {
    cached = loadRuleSet(db, tradingDate);
    rulesCache.set(tradingDate, cached);
  }
  return cached;
}

redis.on("error", (error: unknown) => log.error({ err: error }, "valkey connection error"));
subscriber.on("error", (error: unknown) => log.error({ err: error }, "valkey subscriber error"));

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log.info({ signal }, "worker shutting down");
    controller.abort();
  });
}

try {
  await runMatcher(
    {
      db,
      redis,
      subscriber,
      rules: getRules,
      now: () => new Date(),
      marketClockMode: config.marketClock,
      consumer: config.consumer,
      log,
      channels: { tradeOrders: TRADE_ORDERS_CHANNEL },
    },
    controller.signal,
  );
} finally {
  subscriber.disconnect();
  await redis.quit();
  await closeDb(db);
}
