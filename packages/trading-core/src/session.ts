import type { OrderType, SessionPhase } from "@gemtrade/contracts";

export type OrderPhaseRejection = "ORDER_SESSION_CLOSED" | "ORDER_TYPE_PHASE_MISMATCH";

const ALLOWED_TYPES_BY_PHASE: Readonly<Record<SessionPhase, ReadonlySet<OrderType>>> = {
  ATO: new Set(["LO", "ATO"]),
  CONT: new Set(["LO", "MKT"]),
  BREAK: new Set(),
  ATC: new Set(["LO", "ATC"]),
  CLOSED: new Set(),
};

export function phaseRejection(phase: SessionPhase, type: OrderType): OrderPhaseRejection | null {
  const allowed = ALLOWED_TYPES_BY_PHASE[phase];
  if (allowed.size === 0) {
    return "ORDER_SESSION_CLOSED";
  }
  return allowed.has(type) ? null : "ORDER_TYPE_PHASE_MISMATCH";
}
