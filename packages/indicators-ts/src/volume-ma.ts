import { createSma } from "./sma.js";
import type { Stream } from "./types.js";

export function createVolumeMa(n: number): Stream<number, number | null> {
  return createSma(n);
}
