import { PEER_MEDIAN_MIN } from "@gemtrade/contracts";

const HALF = 2;

/** BR-131: a median is shown only when at least PEER_MEDIAN_MIN peers have a value. */
export function peerMedian(values: readonly (number | null)[]): number | null {
  const present = values.filter((value) => value !== null).toSorted((a, b) => a - b);
  if (present.length < PEER_MEDIAN_MIN) return null;
  const middle = Math.floor(present.length / HALF);
  const upper = present[middle] ?? null;
  if (upper === null) return null;
  if (present.length % HALF === 1) return upper;
  const lower = present[middle - 1] ?? upper;
  return (lower + upper) / HALF;
}
