import { describe, expect, it } from "vitest";

import {
  INTERNAL_JOB_NAMES,
  internalJobNameSchema,
  internalJobRequestSchema,
  internalJobResultSchema,
} from "./internal-jobs.js";

describe("internal job schemas", () => {
  it("internalJobNameSchema options equal the 12 job names in order", () => {
    expect(internalJobNameSchema.options).toEqual([
      "settle-t2",
      "apply-corporate-actions",
      "expire-instruments",
      "mark-to-market",
      "reconcile-ledger",
      "screen-diff",
      "expire-conditional-orders",
      "calendar-reminders",
      "apply-us-corporate-actions",
      "purge-deleted-users",
      "apply-eu-corporate-actions",
      "apply-tse-corporate-actions",
    ]);
    expect(INTERNAL_JOB_NAMES).toEqual(internalJobNameSchema.options);
  });

  it("internalJobRequestSchema rejects non-ISO dates", () => {
    expect(internalJobRequestSchema.safeParse({ tradingDate: "2030-1-7" }).success).toBe(false);
    expect(internalJobRequestSchema.safeParse({ tradingDate: "2030-01-07" }).success).toBe(true);
  });

  it("internalJobResultSchema parses failed result with mismatches detail", () => {
    const parsed = internalJobResultSchema.parse({
      job: "reconcile-ledger",
      tradingDate: "2030-01-07",
      status: "failed",
      rows: 2,
      detail: { mismatches: [] },
    });
    expect(parsed.status).toBe("failed");
    expect(parsed.detail).toEqual({ mismatches: [] });
  });
});
