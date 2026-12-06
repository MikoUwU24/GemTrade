import type { OrderStatus } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import type { RuleSet } from "@gemtrade/trading-core";
import type { Redis } from "ioredis";
import type { Kysely } from "kysely";

import type { WorkerLogger } from "../publish.js";

export type FillResult = "filled" | "no_match" | "duplicate" | "closed" | "expired";

export interface FillTxOutcome {
  readonly result: FillResult;
  readonly userId: string | null;
  readonly status: OrderStatus | null;
  readonly notificationId: string | null;
}

export interface MatcherDeps {
  readonly db: Kysely<DB>;
  readonly redis: Redis;
  readonly rules: (tradingDate: string) => Promise<RuleSet>;
  readonly now: () => Date;
  readonly log: WorkerLogger;
  readonly channels: { readonly tradeOrders: string };
}
