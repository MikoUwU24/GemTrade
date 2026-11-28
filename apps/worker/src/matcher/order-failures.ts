import type { WorkerLogger } from "../publish.js";

export const MAX_ORDER_FILL_ATTEMPTS = 3;

/**
 * Counts deterministic fill failures per order for this process. After
 * MAX_ORDER_FILL_ATTEMPTS the order is skipped by the matcher until restart;
 * it stays open with its hold and is closed by the session-end expiry.
 */
export class OrderFailureTracker {
  private readonly failures = new Map<string, number>();

  constructor(private readonly log: WorkerLogger) {}

  isQuarantined(orderId: string): boolean {
    return (this.failures.get(orderId) ?? 0) >= MAX_ORDER_FILL_ATTEMPTS;
  }

  recordFailure(input: { readonly orderId: string; readonly barStartMs: number; readonly error: unknown }): void {
    const attempts = (this.failures.get(input.orderId) ?? 0) + 1;
    this.failures.set(input.orderId, attempts);
    this.log.error(
      { err: input.error, orderId: input.orderId, barStartMs: input.barStartMs, attempts },
      attempts >= MAX_ORDER_FILL_ATTEMPTS
        ? "order fill failed repeatedly; matcher skips it until restart, investigate the order"
        : "order fill failed; skipped for this bar, retried on the next bar",
    );
  }
}
