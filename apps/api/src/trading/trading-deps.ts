import type { DB } from "@gemtrade/db";
import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import type { RulesCache } from "./rules-cache.js";

export interface TradingDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly marketClock: () => Date;
  readonly rules: RulesCache;
  readonly log: FastifyBaseLogger;
}
