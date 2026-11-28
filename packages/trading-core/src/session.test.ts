import type { OrderType, SessionPhase } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { phaseRejection } from "./index.js";

const MATRIX: readonly [SessionPhase, OrderType, string | null][] = [
  ["ATO", "LO", null],
  ["ATO", "MKT", "ORDER_TYPE_PHASE_MISMATCH"],
  ["ATO", "ATO", null],
  ["ATO", "ATC", "ORDER_TYPE_PHASE_MISMATCH"],
  ["CONT", "LO", null],
  ["CONT", "MKT", null],
  ["CONT", "ATO", "ORDER_TYPE_PHASE_MISMATCH"],
  ["CONT", "ATC", "ORDER_TYPE_PHASE_MISMATCH"],
  ["BREAK", "LO", "ORDER_SESSION_CLOSED"],
  ["BREAK", "MKT", "ORDER_SESSION_CLOSED"],
  ["BREAK", "ATO", "ORDER_SESSION_CLOSED"],
  ["BREAK", "ATC", "ORDER_SESSION_CLOSED"],
  ["ATC", "LO", null],
  ["ATC", "MKT", "ORDER_TYPE_PHASE_MISMATCH"],
  ["ATC", "ATO", "ORDER_TYPE_PHASE_MISMATCH"],
  ["ATC", "ATC", null],
  ["CLOSED", "LO", "ORDER_SESSION_CLOSED"],
  ["CLOSED", "MKT", "ORDER_SESSION_CLOSED"],
  ["CLOSED", "ATO", "ORDER_SESSION_CLOSED"],
  ["CLOSED", "ATC", "ORDER_SESSION_CLOSED"],
];

describe("phaseRejection", () => {
  it.each(MATRIX)("phase %s + %s → %s", (phase, type, expected) => {
    expect(phaseRejection(phase, type)).toBe(expected);
  });
});
