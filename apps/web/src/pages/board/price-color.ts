export type PriceColor = "ceil" | "floor" | "ref" | "up" | "down";

export interface PriceLimits {
  readonly ref: number;
  readonly ceil: number;
  readonly floor: number;
}

const COLOR_CLASSES: Record<PriceColor, string> = {
  ceil: "text-purple-600",
  floor: "text-cyan-600",
  ref: "text-yellow-500",
  up: "text-green-600",
  down: "text-red-600",
};

export function priceColor(px: number, limits: PriceLimits): PriceColor {
  if (px > 0 && limits.ceil > 0 && px >= limits.ceil) return "ceil";
  if (px > 0 && limits.floor > 0 && px <= limits.floor) return "floor";
  if (px === 0 || px === limits.ref) return "ref";
  return px > limits.ref ? "up" : "down";
}

export function priceColorClass(color: PriceColor): string {
  return COLOR_CLASSES[color];
}
