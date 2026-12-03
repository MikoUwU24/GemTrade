import type { PriceLimits } from "../pages/board/price-color";

const FULL_PERCENT = 100;

/** Where `px` sits between floor (0) and ceiling (100), or null when the instrument has no daily band. */
export function limitPosition(px: number, limits: PriceLimits): number | null {
  const span = limits.ceil - limits.floor;
  if (px <= 0 || limits.floor <= 0 || span <= 0) return null;
  const percent = ((px - limits.floor) / span) * FULL_PERCENT;
  return Math.min(FULL_PERCENT, Math.max(0, percent));
}
