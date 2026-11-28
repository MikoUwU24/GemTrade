import type { OrderType } from "@gemtrade/contracts";

const VN_OFFSET_HOURS = 7;
const MS_PER_HOUR = 3_600_000;
const VN_OFFSET_MS = VN_OFFSET_HOURS * MS_PER_HOUR;
const MINUTE_MS = 60_000;
const ISO_DATE_LENGTH = 10;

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

export function tradingDateOf(instant: Date): string {
  return new Date(instant.getTime() + VN_OFFSET_MS).toISOString().slice(0, ISO_DATE_LENGTH);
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
