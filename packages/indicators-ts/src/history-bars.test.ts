import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { indicatorParamsSchema } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { historyBars } from "./index.js";

const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../contracts/fixtures/history-bars/cases.json",
);

interface HistoryBarsCase {
  readonly params: unknown;
  readonly historyBars: number;
}

const cases = (JSON.parse(readFileSync(FIXTURE, "utf8")) as { cases: HistoryBarsCase[] }).cases;

describe("historyBars (BR-24, shared with gemtrade_data history_bars)", () => {
  it.each(cases.map((entry) => [JSON.stringify(entry.params), entry] as const))("%s", (_label, entry) => {
    expect(historyBars(indicatorParamsSchema.parse(entry.params))).toBe(entry.historyBars);
  });
});
