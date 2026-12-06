const DECIMAL_BASE = 10;

export interface FuturesBasisScales {
  readonly future: number;
  readonly index: number;
}

export function futuresBasis(
  futuresPx: number,
  indexValue: number,
  scales: FuturesBasisScales,
): number {
  const futurePoints = futuresPx / DECIMAL_BASE ** scales.future;
  const indexPoints = indexValue / DECIMAL_BASE ** scales.index;
  return Math.round((futurePoints - indexPoints) * DECIMAL_BASE) / DECIMAL_BASE;
}
