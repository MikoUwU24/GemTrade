import type { RuleSet } from "@gemtrade/trading-core";

import type { WorkerLogger } from "./publish.js";

/**
 * Per-trading-date rule-set memo. A rejected load is evicted so the next bar
 * retries it: caching the rejection would stop matching for the whole day
 * after one transient DB error.
 */
export function createRulesMemo(deps: {
  readonly load: (tradingDate: string) => Promise<RuleSet>;
  readonly log: WorkerLogger;
}): (tradingDate: string) => Promise<RuleSet> {
  const cache = new Map<string, Promise<RuleSet>>();
  return (tradingDate) => {
    const cached = cache.get(tradingDate);
    if (cached !== undefined) return cached;
    const loading = deps.load(tradingDate).catch((error: unknown) => {
      cache.delete(tradingDate);
      deps.log.error({ err: error, tradingDate }, "rule set load failed; will retry on the next bar");
      throw error;
    });
    cache.set(tradingDate, loading);
    return loading;
  };
}
