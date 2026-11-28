export type CwMoneyness = "ITM" | "ATM" | "OTM";

export interface CwMoneynessInput {
  readonly underlyingPx: number;
  readonly exercisePrice: number;
}

export function cwMoneyness({ underlyingPx, exercisePrice }: CwMoneynessInput): CwMoneyness {
  if (underlyingPx > exercisePrice) return "ITM";
  if (underlyingPx === exercisePrice) return "ATM";
  return "OTM";
}
