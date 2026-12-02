import { describe, expect, it } from "vitest";

import { FuturesMarkBook } from "./futures-mark-book.js";

const MARK_BASE = 13_000;
const MARK_WARN = 13_200;
const MARK_ALT = 13_500;
const MARK_LIQ = 14_000;

describe("FuturesMarkBook", () => {
  it("stores and updates mark prices per symbol", () => {
    const book = new FuturesMarkBook();
    expect(book.marks().size).toBe(0);

    book.update("S7R1", MARK_WARN);
    book.update("S7R2", MARK_ALT);
    expect(book.marks().get("S7R1")).toBe(MARK_WARN);
    expect(book.marks().get("S7R2")).toBe(MARK_ALT);

    book.update("S7R1", MARK_LIQ);
    expect(book.marks().get("S7R1")).toBe(MARK_LIQ);
  });

  it("returns an isolated snapshot map from marks()", () => {
    const book = new FuturesMarkBook();
    book.update("S7R1", MARK_BASE);
    const snapshot = book.marks();
    book.update("S7R1", MARK_LIQ);

    expect(snapshot.get("S7R1")).toBe(MARK_BASE);
    expect(book.marks().get("S7R1")).toBe(MARK_LIQ);
  });
});
