import { z } from "zod";

export const INTERNAL_JOB_NAMES = [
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
] as const;

export const internalJobNameSchema = z.enum(INTERNAL_JOB_NAMES);

export const internalJobRequestSchema = z.object({
  tradingDate: z.iso.date(),
});

export const internalJobResultSchema = z.object({
  job: internalJobNameSchema,
  tradingDate: z.iso.date(),
  status: z.enum(["success", "partial", "failed"]),
  rows: z.int().nonnegative(),
  detail: z.record(z.string(), z.unknown()),
});

export type InternalJobName = z.infer<typeof internalJobNameSchema>;
export type InternalJobRequest = z.infer<typeof internalJobRequestSchema>;
export type InternalJobResult = z.infer<typeof internalJobResultSchema>;
