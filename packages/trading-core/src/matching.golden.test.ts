import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  type BarInput,
  type FillDraft,
  type MatchableOrder,
  type MatchingContext,
  matchMarketOrderNow,
  matchOrderOnBar,
} from "./index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = resolve(HERE, "../../contracts/fixtures/matching/fill-rule.json");

type FillRuleCase =
  | {
      name: string;
      fn: "onBar";
      order: MatchableOrder;
      bar: BarInput;
      expected: FillDraft | null;
    }
  | {
      name: string;
      fn: "now";
      order: MatchableOrder;
      lastPrice: number;
      referenceBar: BarInput;
      expected: FillDraft | null;
    };

interface FillRuleFixture {
  context: MatchingContext;
  cases: FillRuleCase[];
}

const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as FillRuleFixture;

describe("matching golden cases", () => {
  it.each(fixture.cases)("$name", (testCase) => {
    const result =
      testCase.fn === "onBar"
        ? matchOrderOnBar({
            order: testCase.order,
            bar: testCase.bar,
            context: fixture.context,
          })
        : matchMarketOrderNow({
            order: testCase.order,
            lastPrice: testCase.lastPrice,
            referenceBar: testCase.referenceBar,
            context: fixture.context,
          });
    expect(result).toEqual(testCase.expected);
  });
});
