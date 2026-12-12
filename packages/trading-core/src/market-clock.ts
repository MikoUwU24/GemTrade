import { MARKET_TIME_ZONE, type OrderType } from "@gemtrade/contracts";

import { zonedDateString } from "./time-zone.js";

const MINUTE_MS = 60_000;

export interface MarketClock {
  now(): Date;
}

export function createLiveMarketClock(wall: () => Date): MarketClock {
  return {
    now: () => wall(),
  };
}

export class ReplayMarketClock implements MarketClock {
  private currentMs: number;

  constructor(initialEpochMs = 0) {
    this.currentMs = initialEpochMs;
  }

  advanceTo(epochMs: number): void {
    if (epochMs > this.currentMs) {
      this.currentMs = epochMs;
    }
  }

  now(): Date {
    return new Date(this.currentMs);
  }
}

export function tradingDateOf(instant: Date, timeZone: string = MARKET_TIME_ZONE.vn): string {
  return zonedDateString(instant.getTime(), timeZone);
}

export function minuteStartMs(epochMs: number): number {
  return Math.floor(epochMs / MINUTE_MS) * MINUTE_MS;
}

export function eligibleFromMs(input: {
  readonly placedAtMs: number;
  readonly type: OrderType;
}): number {
  const start = minuteStartMs(input.placedAtMs);
  return input.type === "ATO" || input.type === "ATC" ? start : start + MINUTE_MS;
}
