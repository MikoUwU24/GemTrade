import type { TickTable } from "@gemtrade/contracts";

import { BPS_DENOMINATOR } from "./money.js";
import { tickSizeAt } from "./tick-size.js";

export interface PriceLimits {
  readonly ref: number;
  readonly ceil: number;
  readonly floor: number;
}

export function computePriceLimits(input: {
  readonly ref: number;
  readonly bandBps: number;
  readonly tickTable: TickTable;
}): PriceLimits {
  const { ref, bandBps, tickTable } = input;
  const rawCeil = Math.floor((ref * (BPS_DENOMINATOR + bandBps)) / BPS_DENOMINATOR);
  const ceilTick = tickSizeAt(rawCeil, tickTable);
  const rawFloor = Math.ceil((ref * (BPS_DENOMINATOR - bandBps)) / BPS_DENOMINATOR);
  const floorTick = tickSizeAt(rawFloor, tickTable);
  return {
    ref,
    ceil: rawCeil - (rawCeil % ceilTick),
    floor: Math.ceil(rawFloor / floorTick) * floorTick,
  };
}

export function isWithinLimits(price: number, limits: PriceLimits): boolean {
  return price >= limits.floor && price <= limits.ceil;
}
