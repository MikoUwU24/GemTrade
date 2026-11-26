export const ONE_MEGABYTE_BYTES = 1_048_576;
export const FOUR_MEGABYTES_BYTES = 4_194_304;
export const BACKPRESSURE_CLOSE_TIMEOUT_MS = 10_000;
export const BACKPRESSURE_CLOSE_CODE = 4008;

export type BackpressureAction = "send" | "skip-market" | "close-4008";

export interface BackpressureDecision {
  readonly action: BackpressureAction;
  readonly overFourMbSinceMs: number | null;
}

export function backpressureAction(
  bufferedBytes: number,
  overFourMbSinceMs: number | null,
  nowMs: number,
): BackpressureDecision {
  if (bufferedBytes <= ONE_MEGABYTE_BYTES) {
    return { action: "send", overFourMbSinceMs: null };
  }
  if (bufferedBytes <= FOUR_MEGABYTES_BYTES) {
    return { action: "skip-market", overFourMbSinceMs: null };
  }
  const sinceMs = overFourMbSinceMs ?? nowMs;
  if (nowMs - sinceMs >= BACKPRESSURE_CLOSE_TIMEOUT_MS) {
    return { action: "close-4008", overFourMbSinceMs: sinceMs };
  }
  return { action: "skip-market", overFourMbSinceMs: sinceMs };
}
