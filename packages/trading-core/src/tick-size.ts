import type { TickTable } from "@gemtrade/contracts";

export function tickSizeAt(price: number, table: TickTable): number {
  let tick = table[0]!.tick;
  for (const entry of table) {
    if (price >= entry.minPrice) {
      tick = entry.tick;
    }
  }
  return tick;
}

export function isOnTick(price: number, table: TickTable): boolean {
  return price > 0 && price % tickSizeAt(price, table) === 0;
}
