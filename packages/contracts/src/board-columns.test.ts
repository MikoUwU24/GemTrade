import { expect, it } from "vitest";
import { BOARD_COLUMN_IDS, boardColumnsSchema, DEFAULT_BOARD_COLUMNS } from "./board-columns.js";
import { updateUserSettingsSchema, userSettingsSchema } from "./seasons.js";

it("defaults to all board columns including foreign net", () => {
  expect(boardColumnsSchema.parse(DEFAULT_BOARD_COLUMNS)).toEqual({ order: BOARD_COLUMN_IDS, hidden: [] });
  expect(BOARD_COLUMN_IDS).toContain("foreignNet");
});

it("keeps symbol first and visible", () => {
  const [first, ...rest] = DEFAULT_BOARD_COLUMNS.order;
  expect(boardColumnsSchema.safeParse({ order: [...rest, first], hidden: [] }).success).toBe(false);
  expect(boardColumnsSchema.safeParse({ order: DEFAULT_BOARD_COLUMNS.order, hidden: ["symbol"] }).success).toBe(false);
});

it("allows subsets but rejects duplicates, empty order and unknown ids", () => {
  expect(boardColumnsSchema.safeParse({ order: ["symbol", "volume"], hidden: ["volume"] }).success).toBe(true);
  for (const order of [[], ["symbol", "symbol"], ["symbol", "nope"]]) {
    expect(boardColumnsSchema.safeParse({ order, hidden: [] }).success).toBe(false);
  }
  for (const hidden of [["volume", "volume"], ["nope"]]) {
    expect(boardColumnsSchema.safeParse({ ...DEFAULT_BOARD_COLUMNS, hidden }).success).toBe(false);
  }
});

it("keeps board and onboarding settings on both read and write", () => {
  const input = { publicPerformance: false, startPage: "home", boardColumns: DEFAULT_BOARD_COLUMNS, onboardingDone: true };
  expect(userSettingsSchema.parse(input)).toEqual(input);
  expect(updateUserSettingsSchema.parse(input)).toEqual(input);
});
