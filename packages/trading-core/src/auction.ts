import { MARKET_TIME_ZONE } from "@gemtrade/contracts";

import { zonedLocalToUtcMs } from "./time-zone.js";

/**
 * HOSE opening auction (ATO) runs 09:00–09:15 VN; DNSE stamps its prints at
 * 09:15:01, inside the 09:15 one-minute bar (Ruling 8). That bar is the only
 * one an ATO order may fill on. From the next bar on, the market is in the
 * continuous session and an unfilled ATO order has lapsed, as on HOSE
 * (ruling I8, 2026-11-28). HNX and UPCoM have no ATO phase, so ATO orders
 * (accepted only in the ATO phase, Ruling 12) exist only on HOSE.
 */
const ATO_AUCTION_BAR_VN_TIME = "09:15:00";

export function atoAuctionBarStartMs(
  tradingDate: string,
  timeZone: string = MARKET_TIME_ZONE.vn,
): number {
  return zonedLocalToUtcMs(`${tradingDate}T${ATO_AUCTION_BAR_VN_TIME}`, timeZone);
}

/** True once market time (a bar start or a session event) is past the order's auction bar. */
export function isAtoLapsedAt(input: {
  readonly tradingDate: string;
  readonly atMs: number;
  readonly timeZone?: string;
}): boolean {
  return input.atMs > atoAuctionBarStartMs(input.tradingDate, input.timeZone);
}
