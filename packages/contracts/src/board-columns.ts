import { z } from "zod";

export const BOARD_COLUMN_IDS = [
  "symbol", "ceil", "floor", "ref", "price", "band", "change", "percent", "volume",
  "bid3", "bid2", "bid1", "ask1", "ask2", "ask3", "high", "low", "foreignNet",
] as const;

export type BoardColumnId = (typeof BOARD_COLUMN_IDS)[number];

const columnList = z.array(z.enum(BOARD_COLUMN_IDS)).max(BOARD_COLUMN_IDS.length)
  .refine((ids) => new Set(ids).size === ids.length, "Duplicate board column");

export const boardColumnsSchema = z.strictObject({
  order: columnList.refine((order) => order[0] === "symbol", "Symbol must be first"),
  hidden: columnList.refine((hidden) => !hidden.includes("symbol"), "Symbol must stay visible"),
});

export type BoardColumns = z.infer<typeof boardColumnsSchema>;
export const DEFAULT_BOARD_COLUMNS: BoardColumns = { order: [...BOARD_COLUMN_IDS], hidden: [] };
