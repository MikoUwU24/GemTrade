import { type Market, MARKET_TIME_ZONE } from "@gemtrade/contracts";
import type { DB } from "@gemtrade/db";
import { tradingDateOf } from "@gemtrade/trading-core";
import { settleDueSecurities } from "@gemtrade/trading-store";
import type { Kysely } from "kysely";

import type { WorkerLogger } from "./publish.js";

export const SETTLEMENT_CHECK_INTERVAL_MS = 60_000;

export class SettlementTrigger {
  private readonly db: Kysely<DB>;
  private readonly log: WorkerLogger;
  private readonly run: typeof settleDueSecurities;
  private readonly market: Market;
  private lastTradingDate: string | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(deps: {
    readonly db: Kysely<DB>;
    readonly log: WorkerLogger;
    readonly run?: typeof settleDueSecurities;
    readonly market?: Market;
  }) {
    this.db = deps.db;
    this.log = deps.log;
    this.run = deps.run ?? settleDueSecurities;
    this.market = deps.market ?? "vn";
  }

  /**
   * Runs never overlap. A caller that arrives during a run waits for it and
   * then re-checks its own date, so a date change is never dropped: the bar
   * path relies on settlement for a new date finishing before its bars fill.
   */
  async onMarketTime(now: Date): Promise<void> {
    while (this.inFlight !== null) {
      await this.inFlight;
    }
    const tradingDate = tradingDateOf(now, MARKET_TIME_ZONE[this.market]);
    if (tradingDate === this.lastTradingDate) {
      return;
    }
    this.inFlight = this.execute(tradingDate, now);
    try {
      await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  private async execute(tradingDate: string, now: Date): Promise<void> {
    const result = await this.run(this.db, { tradingDate, now, market: this.market });
    this.lastTradingDate = tradingDate;
    if (result.journalsPosted > 0) {
      this.log.info({ market: this.market, tradingDate, ...result }, "settled due securities");
    }
  }
}
