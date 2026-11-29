import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type BarInput,
  type FillDraft,
  type MatchableOrder,
  type MatchingContext,
  matchMarketOrderNow,
  matchOrderOnBar,
} from "./index.js";

const CONTRACTS_DIR = resolve(dirname(createRequire(import.meta.url).resolve("@gemtrade/contracts")), "..");
const FIXTURE_PATH = resolve(CONTRACTS_DIR, "fixtures/matching/fill-rule.json");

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
