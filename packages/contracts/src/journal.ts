import { z } from "zod";

export const JOURNAL_NOTE_MAX = 2000;
export const JOURNAL_TAG_MAX = 40;
export const CSV_EXPORTS_PER_DAY = 10;
export const CSV_EXPORT_KINDS = ["orders", "fills", "ledger"] as const;

export const roundTripSchema = z.object({
  symbol: z.string(), openedAt: z.iso.datetime(), closedAt: z.iso.datetime(), quantity: z.int().positive(),
  entryValue: z.int(), exitValue: z.int(), fees: z.int().nonnegative(), taxes: z.int().nonnegative(),
  pnl: z.int(), holdingSessions: z.int().nonnegative(), orderIds: z.array(z.uuid()), tags: z.array(z.string()),
});
export type RoundTrip = z.infer<typeof roundTripSchema>;
export const openTripSchema = z.object({
  symbol: z.string(), openedAt: z.iso.datetime(), quantity: z.int(), entryValue: z.int(), orderIds: z.array(z.uuid()),
});
export type OpenTrip = z.infer<typeof openTripSchema>;
export const tradeSummarySchema = z.object({
  tradeCount: z.int().nonnegative(), winRate: z.number().min(0).max(1).nullable(), averagePnl: z.number().nullable(),
  best: roundTripSchema.nullable(), worst: roundTripSchema.nullable(), averageHoldingSessions: z.number().nullable(),
  pnlBySymbol: z.record(z.string(), z.int()), pnlByTag: z.record(z.string(), z.int()),
});
export type TradeSummary = z.infer<typeof tradeSummarySchema>;
export const orderNoteBodySchema = z.object({
  reason: z.string().max(JOURNAL_NOTE_MAX), exitPlan: z.string().max(JOURNAL_NOTE_MAX),
  tag: z.string().trim().min(1).max(JOURNAL_TAG_MAX).nullable(),
});
export type OrderNoteBody = z.infer<typeof orderNoteBodySchema>;
export const orderNoteSchema = orderNoteBodySchema.extend({ orderId: z.uuid(), updatedAt: z.iso.datetime() });
export type OrderNote = z.infer<typeof orderNoteSchema>;
export const journalResponseSchema = z.object({
  accountId: z.uuid(), trips: z.array(roundTripSchema), openTrips: z.array(openTripSchema),
  summary: tradeSummarySchema, notes: z.array(orderNoteSchema), exportsLeftToday: z.int().nonnegative(),
});
export type JournalResponse = z.infer<typeof journalResponseSchema>;
