import { useMemo } from "react";
import { priceColor, priceColorVariable, type PriceLimits } from "../pages/board/price-color";
import { limitPosition } from "./limit-position";

interface LimitRailProperties {
  readonly px: number;
  readonly limits: PriceLimits;
  readonly size?: "sm" | "lg";
}

function segment(from: number, to: number) {
  return { left: `${Math.min(from, to)}%`, width: `${Math.abs(to - from)}%` };
}

/** The daily price band: floor on the left, ceiling on the right, bar drawn from the reference price. */
export function LimitRail({ px, limits, size = "sm" }: LimitRailProperties) {
  const position = limitPosition(px, limits);
  const refPosition = limitPosition(limits.ref, limits);
  const color = priceColorVariable(priceColor(px, limits));
  const barStyle = useMemo(
    () => ({ ...segment(refPosition ?? 0, position ?? 0), backgroundColor: color }),
    [refPosition, position, color],
  );
  const refStyle = useMemo(() => ({ left: `${refPosition ?? 0}%` }), [refPosition]);
  const markStyle = useMemo(() => ({ left: `${position ?? 0}%`, backgroundColor: color }), [position, color]);
  if (position === null || refPosition === null) return null;
  const isLarge = size === "lg";
  return (
    <span aria-hidden className={`relative block w-full ${isLarge ? "h-3" : "h-2"}`}>
      <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-input" />
      <span className="absolute inset-y-0 left-0 w-0.5 bg-floor" />
      <span className="absolute inset-y-0 right-0 w-0.5 bg-ceil" />
      <span className="absolute inset-y-0 w-px bg-ref" style={refStyle} />
      <span className={`absolute top-1/2 -translate-y-1/2 transition-[left,width] duration-300 ${isLarge ? "h-1.5" : "h-1"}`} style={barStyle} />
      <span className={`absolute top-1/2 w-1 -translate-x-1/2 -translate-y-1/2 transition-[left] duration-300 ${isLarge ? "h-3" : "h-2"}`} style={markStyle} />
    </span>
  );
}
