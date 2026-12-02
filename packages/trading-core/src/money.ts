export const BPS_DENOMINATOR = 10_000;

export function assertSafeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer (got ${String(value)})`);
  }
  return value;
}

export function ceilBps(value: number, bps: number): number {
  const product = assertSafeInt(value * bps, `${labelFor("ceilBps", value, bps)}`);
  return Math.ceil(product / BPS_DENOMINATOR);
}

export function floorBps(value: number, bps: number): number {
  const product = assertSafeInt(value * bps, `${labelFor("floorBps", value, bps)}`);
  return Math.floor(product / BPS_DENOMINATOR);
}

export function floorRatioBps(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    throw new RangeError(
      `floorRatioBps denominator must be positive (got ${String(denominator)})`,
    );
  }
  const scaled = assertSafeInt(
    numerator * BPS_DENOMINATOR,
    labelFor("floorRatioBps", numerator, BPS_DENOMINATOR),
  );
  return Math.floor(scaled / denominator);
}

function labelFor(operation: string, value: number, bps: number): string {
  return `${operation}(${String(value)}, ${String(bps)})`;
}
