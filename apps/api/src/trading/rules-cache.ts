import type { DB } from "@gemtrade/db";
import type { RuleSet } from "@gemtrade/trading-core";
import { loadRuleSet } from "@gemtrade/trading-store";
import type { Kysely } from "kysely";

import { TtlCache } from "../market/ttl-cache.js";

const DEFAULT_RULES_TTL_MS = 60_000;

export class RulesCache {
  private readonly db: Kysely<DB>;
  private readonly ttlMs: number;
  private readonly clock: () => Date;
  private readonly caches = new Map<string, TtlCache<RuleSet>>();

  constructor(db: Kysely<DB>, ttlMs = DEFAULT_RULES_TTL_MS, clock: () => Date = () => new Date()) {
    this.db = db;
    this.ttlMs = ttlMs;
    this.clock = clock;
  }

  forDate(tradingDate: string): Promise<RuleSet> {
    let cache = this.caches.get(tradingDate);
    if (cache === undefined) {
      cache = new TtlCache({
        ttlMs: this.ttlMs,
        clock: this.clock,
        load: () => loadRuleSet(this.db, tradingDate),
      });
      this.caches.set(tradingDate, cache);
    }
    return cache.read();
  }
}
