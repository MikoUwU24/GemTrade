import type { Quote } from "@gemtrade/contracts";
import { priceColor, type PriceColor } from "../pages/board/price-color";

export const BREADTH_ORDER: readonly PriceColor[] = ["ceil", "up", "ref", "down", "floor"];

export const BREADTH_LABELS: Record<PriceColor, string> = {
  ceil: "Trần",
  up: "Tăng",
  ref: "Đứng giá",
  down: "Giảm",
  floor: "Sàn",
};

export type Breadth = Record<PriceColor, number>;

/** Instruments without a trade today count as unchanged, as the exchange boards do. */
export function countBreadth(quotes: readonly Quote[]): Breadth {
  const counts: Breadth = { ceil: 0, up: 0, ref: 0, down: 0, floor: 0 };
  for (const quote of quotes) counts[priceColor(quote.px, quote)] += 1;
  return counts;
}
