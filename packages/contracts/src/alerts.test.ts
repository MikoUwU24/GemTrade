import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ALERT_COOLDOWN_DEFAULT_SEC,
  ALERT_COOLDOWN_MAX_SEC,
  ALERT_COOLDOWN_MIN_SEC,
  ALERT_MODES,
  ALERT_NOTE_MAX_LENGTH,
  ALERT_OPERATORS,
  ALERT_STATUSES,
  ALERT_TIMEFRAMES,
  ALERTS_CHANGED_CHANNEL,
  alertChangeEventSchema,
  alertListSchema,
  alertSchema,
  conditionSchema,
  createAlertRequestSchema,
  isTickPriceCondition,
  updateAlertRequestSchema,
  validateCondition,
  type AlertIssueCode,
  type Condition,
} from "./alerts.js";

interface ConditionFixture {
  readonly name: string;
  readonly condition: unknown;
  readonly valid: boolean;
  readonly issues: readonly AlertIssueCode[];
}

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "alerts",
  "conditions.json",
);
const FIXTURES = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8")) as readonly ConditionFixture[];

const PRICE_GTE_CONDITION: Condition = {
  all: [{ left: { kind: "price" }, op: ">=", right: { kind: "const", value: 44_500 } }],
};
const PRICE_LTE_CONDITION: Condition = {
  all: [{ left: { kind: "price" }, op: "<=", right: { kind: "const", value: 44_500 } }],
};
const PRICE_GT_CONDITION: Condition = {
  all: [{ left: { kind: "price" }, op: ">", right: { kind: "const", value: 44_500 } }],
};
const PRICE_CROSS_CONDITION: Condition = {
  all: [{ left: { kind: "price" }, op: "crosses_above", right: { kind: "const", value: 44_500 } }],
};
const TWO_CLAUSE_CONDITION: Condition = {
  all: [
    { left: { kind: "price" }, op: ">=", right: { kind: "const", value: 44_500 } },
    { left: { kind: "volume" }, op: ">", right: { kind: "const", value: 1000 } },
  ],
};
const PRICE_VS_SMA_CONDITION: Condition = {
  all: [
    {
      left: { kind: "price" },
      op: ">=",
      right: { kind: "indicator", params: { id: "sma", n: 20 } },
    },
  ],
};

describe("alert condition fixtures", () => {
  it.each(FIXTURES)("$name", ({ condition, valid, issues }) => {
    const parsed = conditionSchema.safeParse(condition);
    if (!valid && issues.length === 0) {
      expect(parsed.success).toBe(false);
      return;
    }

    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      return;
    }

    const actualCodes = validateCondition(parsed.data).map((issue) => issue.code);
    expect(actualCodes).toEqual(issues);
  });
});

describe("alert condition semantic edge cases", () => {
  it("rejects non-finite const values at schema level", () => {
    const nanCondition = {
      all: [{ left: { kind: "price" }, op: ">=", right: { kind: "const", value: Number.NaN } }],
    };
    const infCondition = {
      all: [
        {
          left: { kind: "price" },
          op: ">=",
          right: { kind: "const", value: Number.POSITIVE_INFINITY },
        },
      ],
    };
    expect(conditionSchema.safeParse(nanCondition).success).toBe(false);
    expect(conditionSchema.safeParse(infCondition).success).toBe(false);
  });

  it("checks symmetrical volume vs price-scale indicators and single-output explicit value", () => {
    const priceVsVolume: Condition = {
      all: [{ left: { kind: "price" }, op: "<", right: { kind: "volume" } }],
    };
    expect(validateCondition(priceVsVolume)).toEqual([{ path: "all.0", code: "VOLUME_VS_PRICE" }]);

    const volumeMaVsBollinger: Condition = {
      all: [
        {
          left: { kind: "indicator", params: { id: "volumeMa", n: 20 } },
          op: ">",
          right: {
            kind: "indicator",
            params: { id: "bollinger", n: 20, k: 2 },
            output: "upper",
          },
        },
      ],
    };
    expect(validateCondition(volumeMaVsBollinger)).toEqual([
      { path: "all.0", code: "VOLUME_VS_PRICE" },
    ]);

    const explicitSingleOutput: Condition = {
      all: [
        {
          left: { kind: "indicator", params: { id: "sma", n: 20 }, output: "value" },
          op: ">",
          right: { kind: "const", value: 100 },
        },
      ],
    };
    expect(validateCondition(explicitSingleOutput)).toEqual([]);
  });
});

describe("isTickPriceCondition", () => {
  it("returns true for single-clause price >= const and price <= const on 1m", () => {
    expect(isTickPriceCondition({ timeframe: "1m", condition: PRICE_GTE_CONDITION })).toBe(true);
    expect(isTickPriceCondition({ timeframe: "1m", condition: PRICE_LTE_CONDITION })).toBe(true);
  });

  it("returns false for 1D timeframe", () => {
    expect(isTickPriceCondition({ timeframe: "1D", condition: PRICE_GTE_CONDITION })).toBe(false);
  });

  it("returns false for strict inequality or crossing operators", () => {
    expect(isTickPriceCondition({ timeframe: "1m", condition: PRICE_GT_CONDITION })).toBe(false);
    expect(isTickPriceCondition({ timeframe: "1m", condition: PRICE_CROSS_CONDITION })).toBe(false);
  });

  it("returns false for multi-clause conditions or non-const right operand", () => {
    expect(isTickPriceCondition({ timeframe: "1m", condition: TWO_CLAUSE_CONDITION })).toBe(false);
    expect(isTickPriceCondition({ timeframe: "1m", condition: PRICE_VS_SMA_CONDITION })).toBe(
      false,
    );
  });
});

describe("alert request schemas", () => {
  it("exposes expected enum constants", () => {
    expect(ALERT_OPERATORS).toEqual([">", "<", ">=", "<=", "crosses_above", "crosses_below"]);
    expect(ALERT_TIMEFRAMES).toEqual(["1m", "1D"]);
    expect(ALERT_MODES).toEqual(["once", "every_bar", "once_per_day"]);
    expect(ALERT_STATUSES).toEqual(["active", "paused", "fired", "expired", "instrument_inactive"]);
  });

  it("defaults cooldownSec to 300 and uppercases symbol in createAlertRequestSchema", () => {
    const parsed = createAlertRequestSchema.parse({
      symbol: " fpt ",
      timeframe: "1m",
      condition: PRICE_GTE_CONDITION,
      mode: "once",
    });
    expect(parsed.symbol).toBe("FPT");
    expect(parsed.cooldownSec).toBe(ALERT_COOLDOWN_DEFAULT_SEC);
  });

  it("rejects out-of-range cooldownSec and overly long note", () => {
    const base = {
      symbol: "FPT",
      timeframe: "1m" as const,
      condition: PRICE_GTE_CONDITION,
      mode: "once" as const,
    };
    const overMaxNote = "x".repeat(ALERT_NOTE_MAX_LENGTH + 1);
    expect(
      createAlertRequestSchema.safeParse({ ...base, cooldownSec: ALERT_COOLDOWN_MIN_SEC - 1 })
        .success,
    ).toBe(false);
    expect(
      createAlertRequestSchema.safeParse({ ...base, cooldownSec: ALERT_COOLDOWN_MAX_SEC + 1 })
        .success,
    ).toBe(false);
    expect(createAlertRequestSchema.safeParse({ ...base, note: overMaxNote }).success).toBe(false);
  });
});

describe("alert update and response schemas", () => {
  it("restricts updateAlertRequestSchema to active or paused", () => {
    expect(updateAlertRequestSchema.parse({ status: "paused" })).toEqual({ status: "paused" });
    expect(updateAlertRequestSchema.parse({ status: "active" })).toEqual({ status: "active" });
    expect(updateAlertRequestSchema.safeParse({ status: "fired" }).success).toBe(false);
  });

  it("validates alertSchema and alertListSchema", () => {
    const alert = alertSchema.parse({
      id: "11111111-1111-4111-8111-111111111111",
      symbol: "FPT",
      timeframe: "1m",
      condition: PRICE_GTE_CONDITION,
      mode: "once",
      cooldownSec: ALERT_COOLDOWN_DEFAULT_SEC,
      tickPrice: true,
      status: "active",
      note: null,
      expiresAt: "2027-03-01T00:00:00.000Z",
      lastFiredAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    expect(alertListSchema.parse({ alerts: [alert] }).alerts).toHaveLength(1);
  });
});

describe("alertChangeEventSchema", () => {
  it("accepts upsert and delete for an alert id and rejects other ops", () => {
    const id = "6f1c2f9e-9a4b-4c1e-8d7a-0b1e2c3d4e5f";
    expect(ALERTS_CHANGED_CHANNEL).toBe("alerts:changed");
    expect(alertChangeEventSchema.parse({ id, op: "upsert" })).toEqual({ id, op: "upsert" });
    expect(alertChangeEventSchema.safeParse({ id, op: "pause" }).success).toBe(false);
    expect(alertChangeEventSchema.safeParse({ id: "a-1", op: "delete" }).success).toBe(false);
  });
});
