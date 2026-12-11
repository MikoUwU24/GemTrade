import { describe, expect, it } from "vitest";

import { JOURNAL_NOTE_MAX, JOURNAL_TAG_MAX, orderNoteBodySchema } from "./journal.js";

describe("orderNoteBodySchema", () => {
  it("rejects reason and exit plan above 2000 characters", () => {
    expect(orderNoteBodySchema.safeParse({ reason: "x".repeat(JOURNAL_NOTE_MAX + 1), exitPlan: "", tag: null }).success).toBe(false);
    expect(orderNoteBodySchema.safeParse({ reason: "", exitPlan: "x".repeat(JOURNAL_NOTE_MAX + 1), tag: null }).success).toBe(false);
  });

  it("rejects empty and overlong tags", () => {
    expect(orderNoteBodySchema.safeParse({ reason: "", exitPlan: "", tag: "" }).success).toBe(false);
    expect(orderNoteBodySchema.safeParse({ reason: "", exitPlan: "", tag: "x".repeat(JOURNAL_TAG_MAX + 1) }).success).toBe(false);
    expect(orderNoteBodySchema.safeParse({ reason: "", exitPlan: "", tag: "Kỷ luật" }).success).toBe(true);
  });
});
