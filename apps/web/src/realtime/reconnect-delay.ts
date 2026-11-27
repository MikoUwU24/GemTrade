const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30_000;
const JITTER_FRACTION = 0.3;
const JITTER_SPAN = 2;
const BACKOFF_BASE = 2;

export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const exponential = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * BACKOFF_BASE ** Math.max(0, attempt));
  const jitter = (random() * JITTER_SPAN - 1) * JITTER_FRACTION;
  return Math.round(exponential * (1 + jitter));
}
