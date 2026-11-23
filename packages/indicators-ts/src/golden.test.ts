import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { IndicatorParams } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import { computeIndicator, warmupBars, type OhlcvSeries } from "./index.js";

const TOLERANCE = 1e-6;
const EXPECTED_FIXTURE_COUNT = 8;
const FIXTURE_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../contracts/fixtures/indicators",
);

interface GoldenCase {
  name: string;
  params: Record<string, number>;
  input: Partial<OhlcvSeries>;
  expected: Record<string, (number | null)[]>;
  warmupBars: number;
}

function expectClose(actual: number | null | undefined, expected: number | null, label: string) {
  if (expected === null) {
    expect(actual, label).toBeNull();
    return;
  }
  expect(actual, label).not.toBeNull();
  const limit = TOLERANCE * Math.max(1, Math.abs(expected));
  expect(Math.abs((actual as number) - expected), label).toBeLessThanOrEqual(limit);
}

function toSeries(input: Partial<OhlcvSeries>): OhlcvSeries {
  const close = input.close ?? [];
  return {
    close,
    high: input.high ?? close,
    low: input.low ?? close,
    volume: input.volume ?? close,
  };
}

const fixtureFiles = readdirSync(FIXTURE_DIR).filter((name) => name.endsWith(".json"));

it("finds every indicator fixture", () => {
  expect(fixtureFiles).toHaveLength(EXPECTED_FIXTURE_COUNT);
});

for (const file of fixtureFiles) {
  const golden = JSON.parse(readFileSync(join(FIXTURE_DIR, file), "utf8")) as {
    indicator: string;
    cases: GoldenCase[];
  };
  describe(golden.indicator, () => {
    for (const goldenCase of golden.cases) {
      const params = { id: golden.indicator, ...goldenCase.params } as IndicatorParams;
      it(`${golden.indicator} ${goldenCase.name} ${JSON.stringify(goldenCase.params)}`, () => {
        const result = computeIndicator(params, toSeries(goldenCase.input));
        for (const [key, expectedSeries] of Object.entries(goldenCase.expected)) {
          expect(result[key]).toHaveLength(expectedSeries.length);
          expectedSeries.forEach((expected, index) =>
            expectClose(result[key]?.[index], expected, `${key}[${index}]`),
          );
        }
        expect(warmupBars(params)).toBe(goldenCase.warmupBars);
      });
    }
  });
}
