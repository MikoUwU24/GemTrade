import { FillAboveHoldPriceError, RuleSetIncompleteError } from "@gemtrade/trading-core";
import { AccountLockTimeout } from "@gemtrade/trading-store";
import { describe, expect, it } from "vitest";

import { isRetryableMatcherError } from "./retryable.js";

describe("isRetryableMatcherError (review I4)", () => {
  it.each([
    ["account lock timeout", new AccountLockTimeout("acc"), true],
    ["admin shutdown 57P01", Object.assign(new Error("terminating connection"), { code: "57P01" }), true],
    ["connection failure class 08", Object.assign(new Error("connection failure"), { code: "08006" }), true],
    ["socket refused", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }), true],
    ["pool connection terminated", new Error("Connection terminated unexpectedly"), true],
    ["fill above hold", new FillAboveHoldPriceError({ price: 2, holdPrice: 1 }), false],
    ["rule set incomplete", new RuleSetIncompleteError("FEES", "2030-01-01"), false],
    ["check violation 23514", Object.assign(new Error("violates check constraint"), { code: "23514" }), false],
    ["range error", new RangeError("unsafe integer"), false],
  ])("%s → %s", (_label, error, expected) => {
    expect(isRetryableMatcherError(error)).toBe(expected);
  });
});
